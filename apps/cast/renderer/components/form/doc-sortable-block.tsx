import { memo, useCallback, useMemo, useRef } from 'react'
import type { ClipboardEvent, KeyboardEvent, PointerEvent, ReactNode } from 'react'
import { Copy, SplitVertical, Trash } from '@phosphor-icons/react'
import { Badge, Button, CaretDown, CaretUp, DotsThree, DropdownMenu, Plus, cn, type MenuEntry } from '@lumacast/ui'
import type { Block } from './doc-editor'
import { useSortableItem } from '../layout/sortable-list'
import { castApi } from '@renderer/runtime/cast-gateway'

/** A find match inside a slide; `current` is the one the search is on. */
export type BlockHighlight = { start: number; end: number; current: boolean }

export type BlockAction = 'add-below' | 'duplicate' | 'split' | 'move-up' | 'move-down' | 'delete'

// Every callback takes the slide id so the editor can hand all rows the same
// functions: a row only re-renders when its own slide changes.
export type SortableBlockProps = {
    index: number
    block: Block
    isActive: boolean
    isSelected: boolean
    isTooLong: boolean
    /** Too long and there is somewhere to split it. */
    canSplit: boolean
    canMoveUp: boolean
    canMoveDown: boolean
    /** The only slide of an empty song: it shows the placeholder and has no menu. */
    isOnlyEmpty: boolean
    highlights?: BlockHighlight[]
    /** Locked while saving: read-only text, no menu. */
    disabled: boolean
    dragDisabled: boolean
    registerRow: (id: string, el: HTMLDivElement | null) => void
    registerContent: (id: string, el: HTMLTextAreaElement | null) => void
    onUpdate: (id: string, content: string) => void
    /** Return true when the editor handled Enter (the row then prevents the default newline). */
    onEnter: (id: string, selectionStart: number, selectionEnd: number) => boolean
    onBackspaceAtStart: (id: string) => void
    /** Raw clipboard text and the selection it replaces; one function for both paste paths. */
    onPaste: (id: string, text: string, selectionStart: number, selectionEnd: number) => void
    /** Called when the caret would leave the block via ArrowUp/ArrowDown.
     *  Return true if the exit was handled (caller preventDefaults). */
    onCaretExit: (id: string, direction: 'up' | 'down') => boolean
    /** Called when Cmd/Ctrl+A escalates from the block's own (already full)
     *  text selection to selecting every block. */
    onSelectAllBlocks: () => void
    onTextareaFocus: (id: string) => void
    onTextareaBlur: () => void
    /** The More menu opened: the slide it belongs to becomes the active one. */
    onActivate: (id: string) => void
    onAction: (id: string, action: BlockAction) => void
}

function isComposing(event: KeyboardEvent) {
    return (event.nativeEvent as unknown as { isComposing?: boolean }).isComposing === true
}

function duplicateShortcut() {
    return castApi?.platform === 'darwin' ? '⌘D' : 'Ctrl+D'
}

function renderHighlights(content: string, highlights: BlockHighlight[]) {
    const parts: ReactNode[] = []
    let at = 0
    for (const { start, end, current } of highlights) {
        parts.push(content.slice(at, start))
        parts.push(<mark key={start} className={cn('rounded-hairline text-transparent', current ? 'bg-brand-soft-hover' : 'bg-brand-soft')}>{content.slice(start, end)}</mark>)
        at = end
    }
    parts.push(content.slice(at))
    return parts
}

type BlockBodyProps = Omit<SortableBlockProps, 'isActive' | 'isSelected' | 'dragDisabled' | 'registerRow'>

// The slide's content. It takes no drag or highlight props, so it re-renders
// only when this slide changes, not when a neighbour is typed in or dragged.
const BlockBody = memo(function BlockBody({
    index, block, isTooLong, canSplit, canMoveUp, canMoveDown, isOnlyEmpty, highlights, disabled,
    registerContent, onUpdate, onEnter, onBackspaceAtStart, onPaste, onCaretExit, onSelectAllBlocks,
    onTextareaFocus, onTextareaBlur, onActivate, onAction,
}: BlockBodyProps) {
    const { id } = block
    const pasteVersion = useRef(0)
    const setContentRef = useCallback(
        (el: HTMLTextAreaElement | null) => registerContent(id, el),
        [id, registerContent],
    )

    const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
        if (disabled) return
        if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'v') {
            e.preventDefault()
            e.stopPropagation()
            const textarea = e.currentTarget
            const { selectionStart, selectionEnd, value } = textarea
            const version = pasteVersion.current
            void castApi.readClipboardText().then((text) => {
                if (!text || version !== pasteVersion.current || !textarea.isConnected || document.activeElement !== textarea) return
                if (textarea.value !== value || textarea.selectionStart !== selectionStart || textarea.selectionEnd !== selectionEnd) return
                onPaste(id, text, selectionStart, selectionEnd)
            }).catch((error) => { console.error('[DocEditor] clipboard failed', error) })
            return
        }

        // Progressive select-all: the first Cmd/Ctrl+A keeps native behavior
        // (select this block's text); once the block is already fully
        // selected — or has nothing to select — the same press escalates to
        // selecting every block, handing control to the root-level block
        // operations.
        if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
            const { selectionStart, selectionEnd, value } = e.currentTarget
            const fullySelected = value.length === 0 || (selectionStart === 0 && selectionEnd === value.length)
            if (fullySelected) {
                e.preventDefault()
                e.stopPropagation()
                e.currentTarget.blur()
                onSelectAllBlocks()
            }
            return
        }

        // Cross-block caret navigation: only when the caret is already on the
        // boundary line (no newline between the caret and the relevant end of
        // the value). Normal in-textarea line movement is untouched.
        if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
            if (!isComposing(e)) {
                const { selectionStart, selectionEnd, value } = e.currentTarget
                if (e.key === 'ArrowUp' && !value.slice(0, selectionStart).includes('\n')) {
                    if (onCaretExit(id, 'up')) e.preventDefault()
                    return
                }
                if (e.key === 'ArrowDown' && !value.slice(selectionEnd).includes('\n')) {
                    if (onCaretExit(id, 'down')) e.preventDefault()
                    return
                }
            }
        }

        // Cmd/Ctrl+Enter is the dialog's save shortcut: it must bubble untouched.
        if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
            if (isComposing(e)) return
            if (onEnter(id, e.currentTarget.selectionStart, e.currentTarget.selectionEnd)) e.preventDefault()
            return
        }

        if (e.key === 'Backspace' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
            && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
            if (isComposing(e)) return
            e.preventDefault()
            onBackspaceAtStart(id)
        }
    }

    // The editor owns Cmd/Ctrl+V and the native paste event alike, so one
    // function decides between inserting a line and laying out several slides.
    // The keydown path's preventDefault guarantees the two never both fire.
    const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
        const raw = e.clipboardData.getData('text')
        if (!raw) return
        e.preventDefault()
        if (disabled) return
        onPaste(id, raw, e.currentTarget.selectionStart, e.currentTarget.selectionEnd)
    }

    const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
        pasteVersion.current += 1
        onUpdate(id, e.currentTarget.value)
    }

    const handleMenuOpenChange = useCallback((open: boolean) => {
        if (open) onActivate(id)
    }, [id, onActivate])

    const entries = useMemo<MenuEntry[]>(() => [
        { id: 'add-below', label: 'Add slide below', icon: <Plus />, onSelect: () => onAction(id, 'add-below') },
        { id: 'duplicate', label: 'Duplicate', icon: <Copy />, shortcut: duplicateShortcut(), onSelect: () => onAction(id, 'duplicate') },
        { id: 'split', label: 'Split', icon: <SplitVertical />, disabled: !canSplit, onSelect: () => onAction(id, 'split') },
        { id: 'move-up', label: 'Move up', icon: <CaretUp />, disabled: !canMoveUp, onSelect: () => onAction(id, 'move-up') },
        { id: 'move-down', label: 'Move down', icon: <CaretDown />, disabled: !canMoveDown, onSelect: () => onAction(id, 'move-down') },
        { separator: true },
        { id: 'delete', label: 'Delete', icon: <Trash />, danger: true, onSelect: () => onAction(id, 'delete') },
    ], [canMoveDown, canMoveUp, canSplit, id, onAction])

    const showMore = !disabled && !isOnlyEmpty

    return (
        <>
            <span className="h-5 w-6 shrink-0 select-none text-right text-label-sm leading-5 text-tertiary group-data-[active=true]/row:text-primary">{index + 1}</span>
            <div className="relative min-w-0 flex-1">
                {highlights ? (
                    // Find matches: the text is transparent, only the marks show, behind the textarea.
                    <div aria-hidden="true" className="pointer-events-none absolute inset-0 whitespace-pre-wrap break-words text-body-md text-transparent">
                        {renderHighlights(block.content, highlights)}
                    </div>
                ) : null}
                <textarea
                    ref={setContentRef}
                    value={block.content}
                    rows={1}
                    spellCheck={false}
                    readOnly={disabled}
                    aria-label={`Slide ${index + 1} lyrics`}
                    className="doc-block relative block field-sizing-content w-full min-w-0 resize-none overflow-hidden whitespace-pre-wrap bg-transparent p-0 text-body-md text-primary outline-none placeholder:text-tertiary"
                    placeholder={isOnlyEmpty ? 'Paste or type lyrics' : undefined}
                    onKeyDown={handleKeyDown}
                    onPaste={handlePaste}
                    onChange={handleChange}
                    onFocus={() => onTextareaFocus(id)}
                    onBlur={() => {
                        pasteVersion.current += 1
                        onTextareaBlur()
                    }}
                />
            </div>
            {isTooLong ? (
                <span className="flex h-5 shrink-0 items-center">
                    <Badge tone="warning" variant="soft" size="md">Too long</Badge>
                </span>
            ) : null}
            {/* Always takes its space so text never reflows when More appears. */}
            <div
                data-no-drag
                className="-my-0.5 flex size-control-sm shrink-0 items-center justify-center opacity-0 group-hover/row:opacity-100 group-data-[active=true]/row:opacity-100 has-[:focus-visible]:opacity-100 has-[[data-popup-open]]:opacity-100"
            >
                {showMore ? (
                    <DropdownMenu
                        align="end"
                        entries={entries}
                        onOpenChange={handleMenuOpenChange}
                        trigger={<Button.Icon variant="ghost" size="md" label={`More for slide ${index + 1}`}><DotsThree /></Button.Icon>}
                    />
                ) : null}
            </div>
        </>
    )
})

export const SortableBlock = memo(function SortableBlock({ isActive, isSelected, dragDisabled, registerRow, ...body }: SortableBlockProps) {
    const { id } = body.block
    const { containerRef, containerStyle, isDragging, handleProps } = useSortableItem(id, dragDisabled)

    const setRowRef = useCallback((el: HTMLDivElement | null) => {
        containerRef(el)
        registerRow(id, el)
    }, [containerRef, id, registerRow])

    // Pointer listeners only. dnd-kit's role, tabIndex and key handling stay off
    // the row: a textarea inside a "button" is invalid and Space/Return belong
    // to typing. The keyboard route to reorder is Move up and Move down.
    const startDrag = handleProps.onPointerDown as ((event: PointerEvent<HTMLDivElement>) => void) | undefined
    const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
        if (!startDrag) return
        const target = event.target as Element
        // A press in the More menu bubbles here through its portal.
        if (!event.currentTarget.contains(target)) return
        if (target.closest('[data-no-drag]')) return
        // A press in the textarea that already has the caret selects text.
        if (target instanceof HTMLTextAreaElement && target === document.activeElement) return
        startDrag(event)
    }

    return (
        <div
            ref={setRowRef}
            style={containerStyle}
            data-block-id={id}
            data-active={isActive ? 'true' : undefined}
            data-selected={isSelected ? 'true' : undefined}
            onPointerDown={handlePointerDown}
            className={cn(
                'group/row flex w-full items-start gap-3 rounded-control p-2',
                isDragging
                    ? 'bg-surface-raised shadow-popover ring-1 ring-(--border-color-primary)'
                    : isSelected ? 'bg-brand-soft' : isActive ? 'bg-tertiary' : 'hover:bg-surface-hover',
            )}
        >
            <BlockBody {...body} />
        </div>
    )
})
