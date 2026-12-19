import { forwardRef, useImperativeHandle, useState, useRef, useCallback, useEffect, useMemo } from 'react'
import type { DragStartEvent } from '@dnd-kit/core'
import { MagnifyingGlass } from '@phosphor-icons/react'
import { ArrowUUpLeft, Button, CaretDown, CaretUp, Plus, ScrollArea, Separator, TextAa, TextField, X, cn } from '@lumacast/ui'
import { SortableBlock, type BlockAction, type BlockHighlight } from './doc-sortable-block'
import { isEditorComposition, isEditorMod } from './doc-keyboard'
import { SortableList, useSortableOrder, type SortableOrderCommit } from '../layout/sortable-list'
import { castApi } from '@renderer/runtime/cast-gateway'
import {
    DEFAULT_LINES_PER_SLIDE,
    MAX_LINES_PER_SLIDE,
    MIN_LINES_PER_SLIDE,
    countLines,
    groupLyricVerses,
    normalizeLineBreaks,
    parseLyricVerses,
    regroupLyricBlocks,
    splitLyricInTwo,
    type LyricSlideBlock,
} from '@renderer/utils/lyric-lines'

const uid = () => Math.random().toString(36).slice(2, 9)

const MAX_HISTORY_DEPTH = 100

export type Block = LyricSlideBlock

export interface LyricDocument { blocks: Block[]; linesPerSlide: number }

export type DocEditorHandle = {
    /** Lays the song out again at this many lines per slide. One undo step, which also brings the old number back. */
    setLinesPerSlide: (lines: number) => void
    /** Makes a slide the active one and scrolls it into view, without moving keyboard focus. */
    activateBlock: (id: string) => void
    /** Puts the caret at the end of the active slide. */
    focus: () => void
}

type DocEditorProps = {
    initialBlocks?: Block[]
    initialLinesPerSlide?: number
    /** Fires on mount and on every change. */
    onChange?: (doc: LyricDocument) => void
    /** Fires on mount and whenever the active slide changes. */
    onActiveBlockChange?: (id: string) => void
    /** Rows that show the "Too long" badge and can be split. */
    tooLongIds?: ReadonlySet<string>
    /** Locked while saving. */
    disabled?: boolean
    className?: string
}

type FocusSnapshot = { id: string; start: number; end: number }

type HistoryEntry = { blocks: Block[]; linesPerSlide: number; focus: FocusSnapshot | null }

type FindMatch = { blockId: string; start: number; end: number }

const END = Number.POSITIVE_INFINITY
const DRAG_THRESHOLD = 4
const NO_IDS: ReadonlySet<string> = new Set()
const ID_SEPARATOR = '\u0000'

function searchPattern(needle: string, matchCase: boolean): RegExp {
    const literal = needle.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&')
    return new RegExp(literal, matchCase ? 'g' : 'giu')
}

function matchesOf(blocks: Block[], needle: string, matchCase: boolean): FindMatch[] {
    if (!needle) return []
    // Match against the original text so offsets remain valid even when
    // lowercasing a character would change its length.
    const pattern = searchPattern(needle, matchCase)
    const out: FindMatch[] = []
    for (const block of blocks) {
        for (const match of block.content.matchAll(pattern)) {
            out.push({ blockId: block.id, start: match.index, end: match.index + match[0].length })
        }
    }
    return out
}

const getBlockId = (block: Block) => block.id

function clampLines(lines: number) {
    return Math.min(MAX_LINES_PER_SLIDE, Math.max(MIN_LINES_PER_SLIDE, Math.round(lines)))
}

/** The slides a multi-line paste becomes, and where the caret lands: at the end of the pasted text. */
function layOutPaste(before: string, pasted: string, after: string, linesPerSlide: number) {
    const combined = normalizeLineBreaks(`${before}${pasted}${after}`)
    const slides = groupLyricVerses(parseLyricVerses(combined), linesPerSlide)
    const prefixLines = normalizeLineBreaks(`${before}${pasted}`).split('\n')
    const rawLines = combined.split('\n')
    const caretLine = prefixLines.length - 1
    const rawLine = rawLines[caretLine] ?? ''
    const preceding = rawLines.slice(0, caretLine).filter(line => line.trim().length > 0)
    let lineIndex = preceding.length
    let tailLength = Math.min(
        Math.max(prefixLines[caretLine].length - (rawLine.length - rawLine.trimStart().length), 0),
        rawLine.trim().length,
    )
    // Blank lines are omitted from slides. Place the caret at the next lyric
    // line, or at the end of the previous one when the paste ends the song.
    if (!rawLine.trim()) {
        if (rawLines.slice(caretLine + 1).some(line => line.trim().length > 0)) {
            tailLength = 0
        } else {
            lineIndex = preceding.length - 1
            tailLength = preceding.at(-1)?.trim().length ?? 0
        }
    }
    let caretSlide = 0
    let caretOffset = 0
    let seen = 0
    if (lineIndex >= 0) {
        for (let slide = 0; slide < slides.length; slide += 1) {
            const lines = slides[slide].content.split('\n')
            if (lineIndex < seen + lines.length) {
                const local = lineIndex - seen
                caretSlide = slide
                caretOffset = lines.slice(0, local).reduce((total, line) => total + line.length + 1, 0) + Math.min(tailLength, lines[local].length)
                break
            }
            seen += lines.length
        }
    }
    return { slides, caretSlide, caretOffset }
}

const DocEditor = forwardRef<DocEditorHandle, DocEditorProps>(function DocEditor(
    { initialBlocks, initialLinesPerSlide = DEFAULT_LINES_PER_SLIDE, onChange, onActiveBlockChange, tooLongIds, disabled = false, className },
    ref,
) {
    const [blocks, setBlocksState] = useState<Block[]>(
        () => (initialBlocks?.length ? initialBlocks : [{ id: uid(), content: '' }]),
    )
    const [linesPerSlide, setLinesState] = useState(() => clampLines(initialLinesPerSlide))
    const [activeId, setActiveIdState] = useState(() => blocks[0].id)
    const [selectedBlockIds, setSelectedBlockIds] = useState<Set<string>>(() => new Set())
    const [canUndo, setCanUndo] = useState(false)
    const [canRedo, setCanRedo] = useState(false)

    const [marquee, setMarquee] = useState<{ left: number; top: number; width: number; height: number } | null>(null)

    // ── Find & replace ──────────────────────────────────────────────
    const [findOpen, setFindOpen] = useState(false)
    const [findText, setFindText] = useState('')
    const [replaceText, setReplaceText] = useState('')
    const [matchCase, setMatchCase] = useState(false)
    // -1 means no match selected yet; the first "next" selects match 0.
    const [activeMatchIdx, setActiveMatchIdx] = useState(-1)
    // "6 replaced" shows until the lyrics, the search or the current match change.
    const [replaced, setReplaced] = useState<{ count: number; blocks: Block[] } | null>(null)

    const contentRefs = useRef<Record<string, HTMLTextAreaElement | null>>({})
    const rowRefs = useRef<Record<string, HTMLDivElement | null>>({})
    // The refs below hold the latest value so handlers shared by every row
    // never close over stale state. They are written when the state is, not
    // after the next render, so two steps in one event see each other.
    const blocksRef = useRef(blocks)
    const linesRef = useRef(linesPerSlide)
    const activeRef = useRef(activeId)
    const selectedRef = useRef(selectedBlockIds)
    const disabledRef = useRef(disabled)
    const tooLongRef = useRef<ReadonlySet<string>>(tooLongIds ?? NO_IDS)
    const rootRef = useRef<HTMLDivElement | null>(null)
    const listRef = useRef<HTMLDivElement | null>(null)
    const dragRef = useRef<{ startX: number; startY: number; active: boolean } | null>(null)
    const pressingRowRef = useRef(false)
    const onChangeRef = useRef(onChange)
    const onActiveBlockChangeRef = useRef(onActiveBlockChange)
    const findOpenRef = useRef(findOpen)
    const findTextRef = useRef(findText)
    const replaceTextRef = useRef(replaceText)
    const matchCaseRef = useRef(matchCase)
    const activeMatchIdxRef = useRef(activeMatchIdx)
    const undoStackRef = useRef<HistoryEntry[]>([])
    const redoStackRef = useRef<HistoryEntry[]>([])
    const typingRef = useRef<{ blockId: string; timer: ReturnType<typeof setTimeout> } | null>(null)
    const findInputRef = useRef<HTMLInputElement | null>(null)
    const findButtonRef = useRef<HTMLButtonElement | null>(null)
    const dragCleanupRef = useRef<(() => void) | null>(null)

    useEffect(() => { disabledRef.current = disabled }, [disabled])
    useEffect(() => { tooLongRef.current = tooLongIds ?? NO_IDS }, [tooLongIds])
    useEffect(() => { onChangeRef.current = onChange }, [onChange])
    useEffect(() => { onActiveBlockChangeRef.current = onActiveBlockChange }, [onActiveBlockChange])
    useEffect(() => { findOpenRef.current = findOpen }, [findOpen])
    useEffect(() => { findTextRef.current = findText }, [findText])
    useEffect(() => { replaceTextRef.current = replaceText }, [replaceText])
    useEffect(() => { matchCaseRef.current = matchCase }, [matchCase])
    useEffect(() => { activeMatchIdxRef.current = activeMatchIdx }, [activeMatchIdx])

    useEffect(() => {
        onChangeRef.current?.({ blocks, linesPerSlide })
    }, [blocks, linesPerSlide])

    useEffect(() => {
        onActiveBlockChangeRef.current?.(activeId)
    }, [activeId])

    // Autofocus the find field when the bar opens so typing starts immediately.
    const focusFind = useCallback(() => {
        findInputRef.current?.focus()
        findInputRef.current?.select()
    }, [])
    useEffect(() => {
        if (!findOpen) return
        requestAnimationFrame(focusFind)
    }, [findOpen, focusFind])

    // ── Document state ──────────────────────────────────────────────

    const setActive = useCallback((id: string) => {
        if (activeRef.current === id) return
        activeRef.current = id
        setActiveIdState(id)
    }, [])

    /**
     * Replaces the slides. The active slide stays unless it is gone (or the
     * caller names another): then the slide that took its place becomes active.
     */
    const applyBlocks = useCallback((next: Block[], active?: string) => {
        const previous = blocksRef.current
        blocksRef.current = next
        setBlocksState(next)
        let target = active ?? activeRef.current
        if (!next.some(b => b.id === target)) {
            const oldIndex = Math.max(0, previous.findIndex(b => b.id === activeRef.current))
            target = next[Math.min(oldIndex, next.length - 1)].id
        }
        setActive(target)
    }, [setActive])

    const applyLines = useCallback((lines: number) => {
        linesRef.current = lines
        setLinesState(lines)
    }, [])

    // ── Selection ───────────────────────────────────────────────────

    const clearSelection = useCallback(() => {
        selectedRef.current = new Set()
        setSelectedBlockIds(prev => (prev.size === 0 ? prev : new Set()))
    }, [])

    const selectAllBlocks = useCallback(() => {
        if (disabledRef.current) return
        const nextSelection = new Set(blocksRef.current.map(b => b.id))
        selectedRef.current = nextSelection
        setSelectedBlockIds(nextSelection)
    }, [])

    // ── History ─────────────────────────────────────────────────────

    const captureFocus = useCallback((): FocusSnapshot | null => {
        const el = document.activeElement
        if (el instanceof HTMLTextAreaElement) {
            const id = Object.keys(contentRefs.current).find(key => contentRefs.current[key] === el)
            if (id) return { id, start: el.selectionStart, end: el.selectionEnd }
        }
        // Focus is on a toolbar button or a menu: the caret belongs to the active slide.
        return { id: activeRef.current, start: END, end: END }
    }, [])

    const syncHistoryFlags = useCallback(() => {
        setCanUndo(undoStackRef.current.length > 0)
        setCanRedo(redoStackRef.current.length > 0)
    }, [])

    const flushTyping = useCallback(() => {
        const typing = typingRef.current
        if (!typing) return
        clearTimeout(typing.timer)
        typingRef.current = null
    }, [])

    const snapshot = useCallback((): HistoryEntry => ({
        blocks: blocksRef.current,
        linesPerSlide: linesRef.current,
        focus: captureFocus(),
    }), [captureFocus])

    const pushCommit = useCallback(() => {
        flushTyping()
        const stack = undoStackRef.current
        stack.push(snapshot())
        if (stack.length > MAX_HISTORY_DEPTH) stack.shift()
        redoStackRef.current = []
        syncHistoryFlags()
    }, [flushTyping, snapshot, syncHistoryFlags])

    // Focus/selection that must land AFTER the next commit (undo/redo, the
    // imperative handle, new slides, find navigation). Applied in an effect so
    // it never races the DOM update — unlike rAF-deferred focus, this is
    // deterministic for elements that don't exist yet.
    const [pendingFocus, setPendingFocus] = useState<FocusSnapshot | null>(null)
    useEffect(() => {
        if (!pendingFocus) return
        const el = contentRefs.current[pendingFocus.id]
        if (el) {
            el.focus()
            const len = el.value.length
            el.setSelectionRange(Math.min(pendingFocus.start, len), Math.min(pendingFocus.end, len))
        }
        setPendingFocus(null)
    }, [pendingFocus])

    const focusBlock = useCallback((id: string, start: number = END, end: number = start) => {
        setPendingFocus({ id, start, end })
    }, [])

    const applySnapshot = useCallback((entry: HistoryEntry) => {
        applyLines(entry.linesPerSlide)
        const focus = entry.focus
        if (focus && entry.blocks.some(b => b.id === focus.id)) {
            applyBlocks(entry.blocks, focus.id)
            setPendingFocus({ id: focus.id, start: focus.start, end: focus.end })
            return
        }
        applyBlocks(entry.blocks)
        setPendingFocus({ id: activeRef.current, start: END, end: END })
    }, [applyBlocks, applyLines])

    const undo = useCallback(() => {
        if (disabledRef.current) return
        flushTyping()
        const entry = undoStackRef.current.pop()
        if (!entry) return
        redoStackRef.current.push(snapshot())
        clearSelection()
        applySnapshot(entry)
        syncHistoryFlags()
    }, [applySnapshot, clearSelection, flushTyping, snapshot, syncHistoryFlags])

    const redo = useCallback(() => {
        if (disabledRef.current) return
        flushTyping()
        const entry = redoStackRef.current.pop()
        if (!entry) return
        undoStackRef.current.push(snapshot())
        clearSelection()
        applySnapshot(entry)
        syncHistoryFlags()
    }, [applySnapshot, clearSelection, flushTyping, snapshot, syncHistoryFlags])

    // ── Focus helpers ───────────────────────────────────────────────

    const getFocusedBlockId = useCallback(() => {
        const el = document.activeElement
        if (!(el instanceof HTMLTextAreaElement)) return null
        return Object.keys(contentRefs.current).find(key => contentRefs.current[key] === el) ?? null
    }, [])

    // ── Block operations ────────────────────────────────────────────

    const deleteBlock = useCallback((id: string) => {
        const curr = blocksRef.current
        const idx = curr.findIndex(b => b.id === id)
        if (idx === -1) return
        if (curr.length === 1) {
            // The only slide is emptied, not removed.
            if (curr[0].content === '') return
            pushCommit()
            applyBlocks([{ id, content: '' }], id)
            focusBlock(id)
            return
        }
        const prevBlock = curr[idx - 1]
        const nextBlock = curr[idx + 1]
        const neighbour = prevBlock ?? nextBlock
        pushCommit()
        applyBlocks(curr.filter(b => b.id !== id), neighbour.id)
        if (prevBlock) focusBlock(prevBlock.id)
        else focusBlock(nextBlock.id, 0)
    }, [applyBlocks, focusBlock, pushCommit])

    const updateBlockRaw = useCallback((id: string, content: string) => {
        applyBlocks(blocksRef.current.map(b => b.id === id ? { ...b, content } : b))
    }, [applyBlocks])

    const updateBlock = useCallback((id: string, content: string, source: 'type' | 'paste') => {
        if (source === 'paste') {
            pushCommit()
        } else {
            // Coalesce consecutive typing in the same block into one history
            // entry: only the first keystroke pushes; the entry closes on a
            // structural change, blur, or a 1s pause.
            const typing = typingRef.current
            if (!typing || typing.blockId !== id) {
                pushCommit()
                const timer = setTimeout(() => { typingRef.current = null }, 1000)
                typingRef.current = { blockId: id, timer }
            } else {
                clearTimeout(typing.timer)
                typing.timer = setTimeout(() => { typingRef.current = null }, 1000)
            }
        }
        updateBlockRaw(id, content)
    }, [pushCommit, updateBlockRaw])

    const handleUpdate = useCallback((id: string, content: string) => {
        if (disabledRef.current) return
        updateBlock(id, content, 'type')
    }, [updateBlock])

    /** One slide as two, the second one active with the caret at its start. */
    const splitAt = useCallback((blockId: string, first: string, second: string) => {
        const curr = blocksRef.current
        const idx = curr.findIndex(b => b.id === blockId)
        if (idx === -1) return
        const created: Block = { id: uid(), content: second }
        pushCommit()
        const next = [...curr]
        next[idx] = { ...curr[idx], content: first }
        next.splice(idx + 1, 0, created)
        applyBlocks(next, created.id)
        focusBlock(created.id, 0)
    }, [applyBlocks, focusBlock, pushCommit])

    const handleEnter = useCallback((id: string, start: number, end: number): boolean => {
        if (disabledRef.current) return false
        const block = blocksRef.current.find(b => b.id === id)
        if (!block) return false
        const before = block.content.slice(0, start)
        const after = block.content.slice(end)
        const onEmptyLine = (before === '' || before.endsWith('\n')) && (after === '' || after.startsWith('\n'))
        // Room left on the slide: the textarea adds the line itself.
        if (!onEmptyLine && countLines(block.content) < linesRef.current) return false
        // The line break at the split would leave an empty line behind: drop it.
        splitAt(id, before.replace(/\n$/, ''), after.replace(/^\n/, ''))
        return true
    }, [splitAt])

    const handleBackspaceAtStart = useCallback((id: string) => {
        if (disabledRef.current) return
        const curr = blocksRef.current
        const idx = curr.findIndex(b => b.id === id)
        if (idx === -1) return
        const block = curr[idx]
        if (block.content === '') {
            deleteBlock(id)
            return
        }
        if (idx === 0) return
        const prevBlock = curr[idx - 1]
        // The two texts stay on separate lines; an empty slide before adds no blank line.
        const joined = prevBlock.content === '' ? block.content : `${prevBlock.content}\n${block.content}`
        const caret = prevBlock.content.length
        pushCommit()
        applyBlocks(curr.flatMap(b => b.id === prevBlock.id ? [{ ...b, content: joined }] : b.id === id ? [] : [b]), prevBlock.id)
        focusBlock(prevBlock.id, caret)
    }, [applyBlocks, deleteBlock, focusBlock, pushCommit])

    // One place for every paste: ⌘V and the native event both end up here.
    const handlePaste = useCallback((id: string, text: string, selectionStart: number, selectionEnd: number) => {
        if (disabledRef.current) return
        const block = blocksRef.current.find(b => b.id === id)
        if (!block) return
        const value = block.content
        const start = Math.min(selectionStart, value.length)
        const end = Math.min(Math.max(selectionEnd, start), value.length)
        const before = value.slice(0, start)
        const after = value.slice(end)
        const normalized = normalizeLineBreaks(text)
        const pastedLines = normalized.includes('\n') ? parseLyricVerses(normalized).flat() : []

        if (!normalized.includes('\n') || pastedLines.length === 1) {
            const inserted = pastedLines.length === 1 ? pastedLines[0] : normalized
            updateBlock(id, `${before}${inserted}${after}`, 'paste')
            focusBlock(id, start + inserted.length)
            return
        }
        if (pastedLines.length === 0) return

        const { slides, caretSlide, caretOffset } = layOutPaste(before, normalized, after, linesRef.current)
        const laidOut: Block[] = slides.map((slide, index) => ({
            id: index === 0 ? id : uid(),
            content: slide.content,
            // The first slide opens a verse only when this one did; later ones as the paste groups them.
            ...((index === 0 ? block.startsVerse : slide.startsVerse) ? { startsVerse: true as const } : {}),
        }))
        const curr = blocksRef.current
        const idx = curr.findIndex(b => b.id === id)
        pushCommit()
        applyBlocks([...curr.slice(0, idx), ...laidOut, ...curr.slice(idx + 1)], laidOut[caretSlide].id)
        focusBlock(laidOut[caretSlide].id, caretOffset)
    }, [applyBlocks, focusBlock, pushCommit, updateBlock])

    const addSlideBelow = useCallback((id: string) => {
        const curr = blocksRef.current
        const idx = curr.findIndex(b => b.id === id)
        if (idx === -1) return
        const created: Block = { id: uid(), content: '' }
        pushCommit()
        applyBlocks([...curr.slice(0, idx + 1), created, ...curr.slice(idx + 1)], created.id)
        focusBlock(created.id)
    }, [applyBlocks, focusBlock, pushCommit])

    const duplicateBlock = useCallback((id: string) => {
        const curr = blocksRef.current
        const idx = curr.findIndex(b => b.id === id)
        if (idx === -1) return
        const copy: Block = { id: uid(), content: curr[idx].content }
        pushCommit()
        applyBlocks([...curr.slice(0, idx + 1), copy, ...curr.slice(idx + 1)], copy.id)
        focusBlock(copy.id)
    }, [applyBlocks, focusBlock, pushCommit])

    const splitBlock = useCallback((id: string) => {
        const curr = blocksRef.current
        const idx = curr.findIndex(b => b.id === id)
        if (idx === -1 || !tooLongRef.current.has(id)) return
        const parts = splitLyricInTwo(curr[idx].content)
        if (!parts) return
        const next = [...curr]
        next[idx] = { ...curr[idx], content: parts[0] }
        next.splice(idx + 1, 0, { id: uid(), content: parts[1] })
        pushCommit()
        applyBlocks(next, id)
    }, [applyBlocks, pushCommit])

    const moveBlock = useCallback((id: string, direction: 'up' | 'down') => {
        const curr = blocksRef.current
        const idx = curr.findIndex(b => b.id === id)
        const swap = direction === 'up' ? idx - 1 : idx + 1
        if (idx === -1 || swap < 0 || swap >= curr.length) return
        const next = [...curr]
        ;[next[swap], next[idx]] = [next[idx], next[swap]]
        pushCommit()
        applyBlocks(next, id)
    }, [applyBlocks, pushCommit])

    const handleAction = useCallback((id: string, action: BlockAction) => {
        if (disabledRef.current) return
        switch (action) {
            case 'add-below': addSlideBelow(id); break
            case 'duplicate': duplicateBlock(id); break
            case 'split': splitBlock(id); break
            case 'move-up': moveBlock(id, 'up'); break
            case 'move-down': moveBlock(id, 'down'); break
            case 'delete': deleteBlock(id); break
        }
    }, [addSlideBelow, deleteBlock, duplicateBlock, moveBlock, splitBlock])

    const addSlideBelowActive = useCallback(() => {
        if (disabledRef.current) return
        addSlideBelow(activeRef.current)
    }, [addSlideBelow])

    const duplicateBlocks = useCallback(() => {
        const curr = blocksRef.current
        const focusedId = getFocusedBlockId()
        if (focusedId) {
            duplicateBlock(focusedId)
            return
        }

        const selected = selectedRef.current
        if (selected.size === 0) {
            duplicateBlock(activeRef.current)
            return
        }
        const dups = curr.filter(b => selected.has(b.id)).map(b => ({ id: uid(), content: b.content }))
        if (dups.length === 0) return
        let lastSelectedIdx = -1
        curr.forEach((b, i) => { if (selected.has(b.id)) lastSelectedIdx = i })
        pushCommit()
        const dupIds = new Set(dups.map(d => d.id))
        applyBlocks([...curr.slice(0, lastSelectedIdx + 1), ...dups, ...curr.slice(lastSelectedIdx + 1)])
        selectedRef.current = dupIds
        setSelectedBlockIds(dupIds)
    }, [applyBlocks, duplicateBlock, getFocusedBlockId, pushCommit])

    // ── Selection (continued) ───────────────────────────────────────

    const deleteSelectedBlocks = useCallback((selected: ReadonlySet<string> = selectedRef.current) => {
        const curr = blocksRef.current
        const remaining = curr.filter(b => !selected.has(b.id))
        if (remaining.length === curr.length) return
        const selection = selectedRef.current
        const sameSelection = selection.size === selected.size && [...selection].every(id => selected.has(id))
        const restoreFocus = sameSelection && document.activeElement === rootRef.current
        const clearRemovedSelection = () => {
            if (sameSelection) {
                clearSelection()
            } else {
                const next = new Set([...selection].filter(id => !selected.has(id)))
                selectedRef.current = next
                setSelectedBlockIds(next)
            }
        }
        if (remaining.length === 0) {
            // Don't allow deleting all — keep one empty block
            pushCommit()
            const keepId = uid()
            applyBlocks([{ id: keepId, content: '' }], keepId)
            clearRemovedSelection()
            if (restoreFocus) focusBlock(keepId)
            return
        }
        const firstSelectedIdx = curr.findIndex(b => selected.has(b.id))
        const focusTargetIdx = Math.max(0, firstSelectedIdx - 1)
        const focusTargetId = remaining[Math.min(focusTargetIdx, remaining.length - 1)]?.id
        pushCommit()
        applyBlocks(remaining, restoreFocus ? focusTargetId : undefined)
        clearRemovedSelection()
        if (restoreFocus && focusTargetId) focusBlock(focusTargetId)
    }, [applyBlocks, clearSelection, focusBlock, pushCommit])

    const moveSelectedBlocks = useCallback((direction: 'up' | 'down') => {
        const selected = selectedRef.current
        if (selected.size === 0) return
        const curr = blocksRef.current
        const selectedIndices = curr
            .map((b, i) => (selected.has(b.id) ? i : -1))
            .filter(i => i >= 0)
        if (selectedIndices.length === 0) return
        if (direction === 'up' && selectedIndices[0] === 0) return
        if (direction === 'down' && selectedIndices[selectedIndices.length - 1] === curr.length - 1) return
        pushCommit()
        const next = [...curr]
        const ordered = direction === 'up' ? selectedIndices : [...selectedIndices].reverse()
        const delta = direction === 'up' ? -1 : 1
        for (const idx of ordered) {
            const swap = idx + delta
            ;[next[swap], next[idx]] = [next[idx], next[swap]]
        }
        applyBlocks(next)
    }, [applyBlocks, pushCommit])

    // ── Cross-block caret navigation ────────────────────────────────

    const handleCaretExit = useCallback((blockId: string, direction: 'up' | 'down'): boolean => {
        const curr = blocksRef.current
        const idx = curr.findIndex(b => b.id === blockId)
        const target = direction === 'up' ? curr[idx - 1] : curr[idx + 1]
        if (!target) return false
        focusBlock(target.id, direction === 'up' ? END : 0)
        return true
    }, [focusBlock])

    // ── Lines per slide ─────────────────────────────────────────────

    const setLinesPerSlide = useCallback((requested: number) => {
        const lines = clampLines(requested)
        const curr = blocksRef.current
        const next = regroupLyricBlocks(curr, lines, uid)
        const unchanged = lines === linesRef.current
            && next.length === curr.length
            && next.every((b, i) => b.id === curr[i].id && b.content === curr[i].content && b.startsVerse === curr[i].startsVerse)
        if (unchanged) return
        pushCommit()
        applyLines(lines)
        applyBlocks(next)
    }, [applyBlocks, applyLines, pushCommit])

    // ── Find & replace ──────────────────────────────────────────────

    const computeMatches = useCallback(() => matchesOf(blocksRef.current, findTextRef.current, matchCaseRef.current), [])

    // State-driven for the visible counter; navigation recomputes from refs
    // so it never acts on stale state mid-event.
    const matches = useMemo(() => matchesOf(blocks, findText, matchCase), [blocks, findText, matchCase])

    // Stepping through matches never takes focus from the find box.
    const showMatch = useCallback((blockId: string) => {
        setActive(blockId)
        rowRefs.current[blockId]?.scrollIntoView?.({ block: 'nearest' })
    }, [setActive])

    const highlights = useMemo(() => {
        if (!findOpen || matches.length === 0) return null
        const byBlock = new Map<string, BlockHighlight[]>()
        matches.forEach((match, index) => {
            const list = byBlock.get(match.blockId) ?? []
            list.push({ start: match.start, end: match.end, current: index === activeMatchIdx })
            byBlock.set(match.blockId, list)
        })
        return byBlock
    }, [activeMatchIdx, findOpen, matches])
    const noMatches = disabled || matches.length === 0
    const stillReplaced = replaced !== null && replaced.blocks === blocks
    const findStatus = !findText ? ''
        : stillReplaced ? `${replaced.count} replaced`
        : matches.length === 0 ? 'No matches'
        : activeMatchIdx >= 0 ? `${activeMatchIdx + 1} of ${matches.length}`
        : `${matches.length} ${matches.length === 1 ? 'match' : 'matches'}`

    const changeFindText = useCallback((value: string) => {
        setFindText(value)
        setActiveMatchIdx(-1)
        activeMatchIdxRef.current = -1
        setReplaced(null)
    }, [])

    const toggleMatchCase = useCallback(() => {
        setMatchCase(v => !v)
        setActiveMatchIdx(-1)
        activeMatchIdxRef.current = -1
        setReplaced(null)
    }, [])

    const gotoMatch = useCallback((index: number) => {
        const ms = computeMatches()
        if (ms.length === 0) return
        const wrapped = ((index % ms.length) + ms.length) % ms.length
        activeMatchIdxRef.current = wrapped
        setActiveMatchIdx(wrapped)
        setReplaced(null)
        showMatch(ms[wrapped].blockId)
    }, [computeMatches, showMatch])

    const findNext = useCallback(() => {
        gotoMatch(activeMatchIdxRef.current + 1)
    }, [gotoMatch])

    const findPrev = useCallback(() => {
        gotoMatch(activeMatchIdxRef.current < 0 ? -1 : activeMatchIdxRef.current - 1)
    }, [gotoMatch])

    const closeFind = useCallback(() => {
        setFindOpen(false)
        setActiveMatchIdx(-1)
        activeMatchIdxRef.current = -1
        setReplaced(null)
        // The bar takes focus with it: hand it back to the button that opened it.
        findButtonRef.current?.focus()
    }, [])

    const openFind = useCallback(() => {
        if (findOpenRef.current) focusFind()
        else setFindOpen(true)
    }, [focusFind])

    // Replace and Replace all turn off with the last match. A button that turns
    // off drops keyboard focus, so the editor takes it: ⌘Z and Escape keep working.
    const takeFocusFromButton = useCallback(() => {
        if (document.activeElement instanceof HTMLButtonElement) rootRef.current?.focus({ preventScroll: true })
    }, [])

    const replaceCurrent = useCallback(() => {
        if (disabledRef.current) return
        const needle = findTextRef.current
        if (!needle) return
        const ms = computeMatches()
        if (ms.length === 0) return
        const idx = activeMatchIdxRef.current < 0 ? 0 : ((activeMatchIdxRef.current % ms.length) + ms.length) % ms.length
        const match = ms[idx]
        const block = blocksRef.current.find(b => b.id === match.blockId)
        if (!block) return
        const segment = block.content.slice(match.start, match.end)
        const actual = searchPattern(needle, matchCaseRef.current).exec(segment)
        // The match may have gone stale (edited underneath us) — reselect
        // instead of corrupting content.
        if (!actual || actual[0] !== segment) {
            gotoMatch(idx)
            return
        }
        pushCommit()
        setReplaced(null)
        const replacement = replaceTextRef.current
        const nextContent = block.content.slice(0, match.start) + replacement + block.content.slice(match.end)
        updateBlockRaw(match.blockId, nextContent)
        // Compute the match to advance to synchronously against the already-
        // updated content — no dependence on commit timing.
        const nextBlocks = blocksRef.current
        const replacedBlockIdx = nextBlocks.findIndex(b => b.id === match.blockId)
        const ms2 = matchesOf(nextBlocks, needle, matchCaseRef.current)
        const minStart = match.start + replacement.length
        let idx2 = ms2.findIndex(m2 => {
            const bi = nextBlocks.findIndex(b => b.id === m2.blockId)
            return bi > replacedBlockIdx || (bi === replacedBlockIdx && m2.start >= minStart)
        })
        if (idx2 === -1 && ms2.length > 0) idx2 = 0
        if (idx2 === -1) {
            setActiveMatchIdx(-1)
            activeMatchIdxRef.current = -1
            takeFocusFromButton()
            return
        }
        activeMatchIdxRef.current = idx2
        setActiveMatchIdx(idx2)
        showMatch(ms2[idx2].blockId)
    }, [computeMatches, gotoMatch, pushCommit, showMatch, takeFocusFromButton, updateBlockRaw])

    const replaceAll = useCallback(() => {
        if (disabledRef.current) return
        const ms = computeMatches()
        if (ms.length === 0) return
        pushCommit()
        const replacement = replaceTextRef.current
        const byBlock = new Map<string, FindMatch[]>()
        for (const match of ms) {
            const list = byBlock.get(match.blockId) ?? []
            list.push(match)
            byBlock.set(match.blockId, list)
        }
        const changed = new Map<string, string>()
        for (const [blockId, list] of byBlock) {
            const block = blocksRef.current.find(b => b.id === blockId)
            if (!block) continue
            let content = block.content
            // Last-to-first keeps earlier offsets valid while splicing.
            for (const match of [...list].sort((a, b) => b.start - a.start)) {
                content = content.slice(0, match.start) + replacement + content.slice(match.end)
            }
            changed.set(blockId, content)
        }
        applyBlocks(blocksRef.current.map(b => changed.has(b.id) ? { ...b, content: changed.get(b.id)! } : b))
        setActiveMatchIdx(-1)
        activeMatchIdxRef.current = -1
        setReplaced({ count: ms.length, blocks: blocksRef.current })
        takeFocusFromButton()
    }, [applyBlocks, computeMatches, pushCommit, takeFocusFromButton])

    // ── Keyboard ────────────────────────────────────────────────────

    // Focus the root when selection becomes active so keyboard handlers receive events.
    useEffect(() => {
        if (selectedBlockIds.size === 0) return
        if (document.activeElement instanceof HTMLTextAreaElement) return
        rootRef.current?.focus()
    }, [selectedBlockIds])

    const handleRootKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
        // Keys pressed in the More menu bubble here through its portal: not ours.
        if (!rootRef.current?.contains(event.target as Node)) return
        // A row's own controls keep their keys.
        if (event.target instanceof Element && event.target.closest('[data-no-drag]')) return
        if (disabledRef.current || event.defaultPrevented || isEditorComposition(event.nativeEvent)) return
        const isMod = isEditorMod(event)
        const keyLower = event.key.toLowerCase()
        const targetIsTextarea = event.target instanceof HTMLTextAreaElement
        // The find bar's inputs own their text editing — only find-specific
        // shortcuts apply there.
        const targetIsFindInput = event.target instanceof HTMLInputElement

        // Universal shortcuts — these work inside textareas too so there is a
        // single consistent history / command surface. Cmd/Ctrl+Enter is left
        // alone: it bubbles to whoever saves.
        if (!targetIsFindInput) {
            if ((isMod || isEditorMod(event, true)) && keyLower === 'z') {
                event.preventDefault()
                event.stopPropagation()
                if (event.repeat) return
                if (event.shiftKey) redo()
                else undo()
                return
            }
            if (isMod && keyLower === 'y') {
                event.preventDefault()
                event.stopPropagation()
                if (event.repeat) return
                redo()
                return
            }
            if (isMod && keyLower === 'd') {
                event.preventDefault()
                event.stopPropagation()
                if (event.repeat) return
                duplicateBlocks()
                return
            }
        }
        if (isMod && keyLower === 'f') {
            event.preventDefault()
            event.stopPropagation()
            if (event.repeat) return
            openFind()
            return
        }
        if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && findOpenRef.current) {
            event.preventDefault()
            event.stopPropagation()
            closeFind()
            return
        }

        if (targetIsTextarea || targetIsFindInput) return

        // Clipboard / select-all — must not fire inside a textarea
        if (isMod && keyLower === 'a') {
            event.preventDefault()
            event.stopPropagation()
            if (event.repeat) return
            selectAllBlocks()
            return
        }

        if (selectedBlockIds.size === 0) return

        if (isMod && (keyLower === 'c' || keyLower === 'x')) {
            event.preventDefault()
            event.stopPropagation()
            if (event.repeat) return
            const copied = blocksRef.current
                .filter(b => selectedRef.current.has(b.id))
                .map(({ id, content, startsVerse }) => ({ id, content, startsVerse }))
            const text = copied.map(b => b.content).join('\n\n')
            // Cut deletes only after the clipboard write lands — a failed
            // write must not destroy the selected blocks.
            void castApi.writeClipboardText(text)
                .then(() => {
                    if (keyLower !== 'x' || disabledRef.current || !rootRef.current) return
                    const current = new Map(blocksRef.current.map(b => [b.id, b]))
                    // A delayed write must never delete lyrics edited since the cut.
                    if (copied.some(b => {
                        const now = current.get(b.id)
                        return !now || now.content !== b.content || now.startsVerse !== b.startsVerse
                    })) return
                    deleteSelectedBlocks(new Set(copied.map(b => b.id)))
                })
                .catch((error) => { console.error('[DocEditor] clipboard failed', error) })
            return
        }

        if ((event.key === 'Backspace' || event.key === 'Delete')
            && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
            event.preventDefault()
            event.stopPropagation()
            deleteSelectedBlocks()
            return
        }
        if (event.key === 'ArrowUp' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
            event.preventDefault()
            event.stopPropagation()
            moveSelectedBlocks('up')
            return
        }
        if (event.key === 'ArrowDown' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
            event.preventDefault()
            event.stopPropagation()
            moveSelectedBlocks('down')
            return
        }
        if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
            event.preventDefault()
            event.stopPropagation()
            clearSelection()
        }
    }, [clearSelection, closeFind, deleteSelectedBlocks, duplicateBlocks, moveSelectedBlocks, redo, openFind, selectAllBlocks, selectedBlockIds.size, undo])

    const handleTextareaFocus = useCallback((id: string) => {
        setActive(id)
        // A press that starts a drag keeps the multi-selection, so it can move together.
        if (!pressingRowRef.current) clearSelection()
    }, [clearSelection, setActive])

    const handleTextareaBlur = useCallback(() => {
        flushTyping()
    }, [flushTyping])

    const registerRow = useCallback((id: string, el: HTMLDivElement | null) => {
        if (el) rowRefs.current[id] = el
        else delete rowRefs.current[id]
    }, [])

    const registerContent = useCallback((id: string, el: HTMLTextAreaElement | null) => {
        if (el) contentRefs.current[id] = el
        else delete contentRefs.current[id]
    }, [])

    // ── List pointer handling ───────────────────────────────────────

    const handleListPointerDownCapture = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return
        const target = event.target as Element
        if (!target.closest?.('[data-block-id]')) return
        pressingRowRef.current = true
        const release = () => {
            window.removeEventListener('pointerup', release)
            window.removeEventListener('pointercancel', release)
            // After the click that follows the press has been handled.
            setTimeout(() => { pressingRowRef.current = false }, 0)
        }
        window.addEventListener('pointerup', release)
        window.addEventListener('pointercancel', release)
    }, [])

    // A click on a row outside its text (number, padding) puts the caret at the end of its text.
    const handleListClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
        if (disabledRef.current) return
        const target = event.target as Element
        const row = target.closest?.('[data-block-id]') as HTMLElement | null
        if (!row || !event.currentTarget.contains(row) || target.closest('[data-no-drag]')) return
        const id = row.dataset.blockId
        if (!id) return
        clearSelection()
        if (target instanceof HTMLTextAreaElement) return
        focusBlock(id)
    }, [clearSelection, focusBlock])

    // ── Marquee (rubber-band) selection ─────────────────────────────
    // A drag started on empty space in the list (never on a row) draws a
    // selection rectangle and selects every block it crosses. A plain click
    // there clears the selection.

    const selectBlocksInRect = useCallback((top: number, bottom: number) => {
        const ids = new Set<string>()
        for (const block of blocksRef.current) {
            const row = rowRefs.current[block.id]
            if (!row) continue
            const r = row.getBoundingClientRect()
            if (r.bottom >= top && r.top <= bottom) ids.add(block.id)
        }
        selectedRef.current = ids
        setSelectedBlockIds(prev => {
            if (prev.size === ids.size && [...ids].every(id => prev.has(id))) return prev
            return ids
        })
    }, [])

    const handlePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0 || disabledRef.current) return
        // Only the list's own empty space: rows, More and its menu never start a selection box.
        if (event.target !== event.currentTarget) return
        dragRef.current = { startX: event.clientX, startY: event.clientY, active: false }

        const onMove = (e: PointerEvent) => {
            const drag = dragRef.current
            if (!drag) return
            if (!drag.active) {
                const moved = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY)
                if (moved < DRAG_THRESHOLD) return
                drag.active = true
                // Drop any caret/text selection and the focused textarea so the
                // root keyboard handlers (delete / move / escape) take over.
                window.getSelection()?.removeAllRanges()
                if (document.activeElement instanceof HTMLTextAreaElement) {
                    document.activeElement.blur()
                }
            }
            e.preventDefault()
            window.getSelection()?.removeAllRanges()
            const left = Math.min(drag.startX, e.clientX)
            const right = Math.max(drag.startX, e.clientX)
            const top = Math.min(drag.startY, e.clientY)
            const bottom = Math.max(drag.startY, e.clientY)
            const listRect = listRef.current?.getBoundingClientRect()
            if (listRect) {
                setMarquee({
                    left: left - listRect.left,
                    top: top - listRect.top,
                    width: right - left,
                    height: bottom - top,
                })
            }
            selectBlocksInRect(top, bottom)
        }

        const onUp = () => {
            dragCleanupRef.current?.()
            const drag = dragRef.current
            dragRef.current = null
            setMarquee(null)
            // A click with no drag on empty space clears the selection.
            if (drag && !drag.active) clearSelection()
        }

        const onCancel = () => {
            dragCleanupRef.current?.()
            dragRef.current = null
            setMarquee(null)
            clearSelection()
        }

        dragCleanupRef.current?.()
        dragCleanupRef.current = () => {
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
            window.removeEventListener('pointercancel', onCancel)
            if (dragCleanupRef.current) dragCleanupRef.current = null
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onCancel)
    }, [clearSelection, selectBlocksInRect])

    useEffect(() => {
        return () => {
            dragCleanupRef.current?.()
            dragRef.current = null
        }
    }, [])

    // ── Reordering by dragging ──────────────────────────────────────

    const commitOrder = useCallback(({ orderedIds }: SortableOrderCommit) => {
        const curr = blocksRef.current
        const byId = new Map(curr.map(b => [b.id, b]))
        const placed = new Set(orderedIds)
        const next = [
            ...orderedIds.flatMap(id => byId.has(id) ? [byId.get(id)!] : []),
            ...curr.filter(b => !placed.has(b.id)),
        ]
        if (next.length === curr.length && next.every((b, i) => b === curr[i])) return
        pushCommit()
        applyBlocks(next)
    }, [applyBlocks, pushCommit])

    const { items: orderedBlocks, dnd } = useSortableOrder({
        items: blocks,
        getId: getBlockId,
        commit: commitOrder,
        disabled,
        selectedIds: selectedBlockIds,
    })

    // A new array only when the order changes, so typing in a slide does not
    // refresh every row's sortable context.
    const idsKey = dnd.ids.join(ID_SEPARATOR)
    const stableIds = useMemo(() => idsKey.split(ID_SEPARATOR), [idsKey])
    const dragging = dnd.activeId !== null
    const dndOnDragStart = dnd.onDragStart

    const handleDragStart = useCallback((event: DragStartEvent) => {
        // The press that started the drag focused the textarea and may have begun a
        // text selection: neither survives into the drag.
        const el = document.activeElement
        if (el instanceof HTMLTextAreaElement && rootRef.current?.contains(el)) {
            el.setSelectionRange(el.selectionEnd, el.selectionEnd)
            el.blur()
        }
        window.getSelection()?.removeAllRanges()
        // Focus stays in the editor, so ⌘Z works straight after the drop.
        rootRef.current?.focus({ preventScroll: true })
        setActive(String(event.active.id))
        dndOnDragStart(event)
    }, [dndOnDragStart, setActive])

    // ── Imperative handle ───────────────────────────────────────────

    useImperativeHandle(ref, () => ({
        setLinesPerSlide: (lines: number) => {
            if (disabledRef.current) return
            setLinesPerSlide(lines)
        },
        activateBlock: (id: string) => {
            if (!blocksRef.current.some(b => b.id === id)) return
            setActive(id)
            rowRefs.current[id]?.scrollIntoView?.({ block: 'nearest' })
        },
        focus: () => { focusBlock(activeRef.current) },
    }), [focusBlock, setActive, setLinesPerSlide])

    // ── Render ──────────────────────────────────────────────────────

    const tooLong = tooLongIds ?? NO_IDS
    const isOnlyEmpty = blocks.length === 1 && blocks[0].content === ''

    return (
        // Delegation container, not a widget: it receives key events bubbling
        // from the blocks (each a real textarea) for editor-wide shortcuts, so
        // it carries no role.
        <div
            ref={rootRef}
            role="presentation"
            tabIndex={-1}
            onKeyDown={handleRootKeyDown}
            className={cn('relative flex h-full min-h-0 w-full flex-col outline-none', className)}
        >
            <div className="flex h-10 shrink-0 items-center gap-1 border-b border-secondary px-4">
                <Button.Icon variant="ghost" size="md" label="Undo" disabled={disabled || !canUndo} onClick={undo}>
                    <ArrowUUpLeft />
                </Button.Icon>
                <Button.Icon variant="ghost" size="md" label="Redo" disabled={disabled || !canRedo} onClick={redo}>
                    <ArrowUUpLeft mirrored />
                </Button.Icon>
                <Separator orientation="vertical" className="h-4 self-auto" />
                <Button.Icon ref={findButtonRef} variant="ghost" size="md" label="Find and replace" pressed={findOpen} disabled={disabled} onClick={() => { if (findOpen) closeFind(); else setFindOpen(true) }}>
                    <MagnifyingGlass />
                </Button.Icon>
                <div className="flex-1" />
                <Button size="md" disabled={disabled} onClick={addSlideBelowActive}>
                    <Plus className="size-icon-md" />
                    Add slide
                </Button>
            </div>
            {findOpen && (
                <div data-testid="doc-find-bar" className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] gap-2 border-b border-secondary px-4 py-2">
                    <TextField
                        size="sm"
                        aria-label="Find"
                        ref={findInputRef}
                        value={findText}
                        onValueChange={changeFindText}
                        onKeyDown={e => {
                            if (e.key !== 'Enter' || isEditorComposition(e.nativeEvent) || e.metaKey || e.ctrlKey || e.altKey) return
                            e.preventDefault()
                            if (e.shiftKey) findPrev()
                            else findNext()
                        }}
                        placeholder="Find"
                        disabled={disabled}
                        inputProps={{ 'data-testid': 'doc-find-input' }}
                    >
                        {findStatus ? (
                            <span role="status" data-testid="doc-find-count" className="shrink-0 whitespace-nowrap text-label-sm text-tertiary">{findStatus}</span>
                        ) : null}
                    </TextField>
                    <div className="flex items-center gap-1">
                        <Button.Icon variant="default" size="md" label="Previous match" data-testid="doc-find-prev" disabled={noMatches} onClick={findPrev}>
                            <CaretUp />
                        </Button.Icon>
                        <Button.Icon variant="default" size="md" label="Next match" data-testid="doc-find-next" disabled={noMatches} onClick={findNext}>
                            <CaretDown />
                        </Button.Icon>
                        <Button.Icon
                            variant="default"
                            size="md"
                            label="Match case"
                            data-testid="doc-find-match-case"
                            pressed={matchCase}
                            disabled={disabled}
                            className={matchCase ? 'bg-brand-soft text-brand hover:bg-brand-soft-hover' : undefined}
                            onClick={toggleMatchCase}
                        >
                            <TextAa />
                        </Button.Icon>
                        <Button.Icon variant="ghost" size="md" label="Close find and replace" data-testid="doc-find-close" disabled={disabled} className="ml-auto" onClick={closeFind}>
                            <X />
                        </Button.Icon>
                    </div>
                    <TextField
                        size="sm"
                        aria-label="Replace with"
                        value={replaceText}
                        onValueChange={setReplaceText}
                        onKeyDown={e => {
                            if (e.key !== 'Enter' || isEditorComposition(e.nativeEvent) || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
                            e.preventDefault()
                            if (e.repeat) return
                            replaceCurrent()
                        }}
                        placeholder="Replace with"
                        disabled={disabled}
                        inputProps={{ 'data-testid': 'doc-replace-input' }}
                    />
                    <div className="flex items-center gap-2">
                        <Button size="md" data-testid="doc-find-replace" disabled={noMatches} onClick={replaceCurrent}>Replace</Button>
                        <Button size="md" data-testid="doc-find-replace-all" disabled={noMatches} onClick={replaceAll}>Replace all</Button>
                    </div>
                </div>
            )}
            <ScrollArea
                className={cn('flex-1', disabled && 'opacity-50')}
                viewportClassName="[&>div]:flex [&>div]:min-h-full [&>div]:flex-col"
            >
                <SortableList.Root {...dnd} ids={stableIds} onDragStart={handleDragStart} layout="vertical">
                    {/* The list fills the viewport, so there is always empty space to start a selection box from. */}
                    <div
                        ref={listRef}
                        role="presentation"
                        data-testid="doc-list"
                        onPointerDownCapture={handleListPointerDownCapture}
                        onPointerDown={handlePointerDown}
                        onClick={handleListClick}
                        className={cn('relative flex flex-1 flex-col gap-0.5 p-2', (marquee || dragging) && 'select-none')}
                    >
                        {orderedBlocks.map((block, index) => (
                            <SortableBlock
                                key={block.id}
                                index={index}
                                block={block}
                                isActive={block.id === activeId}
                                isSelected={selectedBlockIds.has(block.id)}
                                isTooLong={tooLong.has(block.id)}
                                canSplit={tooLong.has(block.id) && splitLyricInTwo(block.content) !== null}
                                canMoveUp={index > 0}
                                canMoveDown={index < orderedBlocks.length - 1}
                                isOnlyEmpty={isOnlyEmpty}
                                highlights={highlights?.get(block.id)}
                                disabled={disabled}
                                dragDisabled={dnd.disabled}
                                registerRow={registerRow}
                                registerContent={registerContent}
                                onUpdate={handleUpdate}
                                onEnter={handleEnter}
                                onBackspaceAtStart={handleBackspaceAtStart}
                                onPaste={handlePaste}
                                onCaretExit={handleCaretExit}
                                onSelectAllBlocks={selectAllBlocks}
                                onTextareaFocus={handleTextareaFocus}
                                onTextareaBlur={handleTextareaBlur}
                                onActivate={setActive}
                                onAction={handleAction}
                            />
                        ))}
                        {marquee && (
                            <div
                                className="pointer-events-none absolute z-10 rounded-control border border-brand bg-brand-subtle"
                                style={{
                                    left: marquee.left,
                                    top: marquee.top,
                                    width: marquee.width,
                                    height: marquee.height,
                                }}
                            />
                        )}
                    </div>
                </SortableList.Root>
            </ScrollArea>
        </div>
    )
})

export default DocEditor
