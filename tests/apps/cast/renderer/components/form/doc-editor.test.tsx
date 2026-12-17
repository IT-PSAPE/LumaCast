import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react'
import { createRef, type ReactNode } from 'react'
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core'
import DocEditor, { type Block, type DocEditorHandle, type LyricDocument } from '../../../../../../apps/cast/renderer/components/form/doc-editor'

// dnd-kit is mocked the way the shared sortable-list tests do it: the context
// hands the drag callbacks to the test, and every row's sortable carries a spy
// as its pointer listener, so the test sees which presses may start a drag.
const mocks = vi.hoisted(() => ({
    dndProps: null as null | {
        onDragStart: (event: DragStartEvent) => void
        onDragEnd: (event: DragEndEvent) => void
        onDragCancel: () => void
    },
    startDrag: vi.fn(),
    sortableDisabled: [] as boolean[],
}))

vi.mock('@dnd-kit/core', () => ({
    closestCenter: vi.fn(),
    DndContext: ({ children, onDragStart, onDragEnd, onDragCancel }: { children: ReactNode; onDragStart: (event: DragStartEvent) => void; onDragEnd: (event: DragEndEvent) => void; onDragCancel: () => void }) => {
        mocks.dndProps = { onDragStart, onDragEnd, onDragCancel }
        return <div data-testid="dnd-context">{children}</div>
    },
    DragOverlay: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    KeyboardSensor: class KeyboardSensor {},
    PointerSensor: class PointerSensor {},
    TouchSensor: class TouchSensor {},
    MeasuringStrategy: { Always: 0, BeforeDragging: 1, WhileDragging: 2 },
    useSensor: vi.fn((_sensor, options) => ({ options })),
    useSensors: vi.fn((...sensors) => sensors),
}))

vi.mock('@dnd-kit/sortable', () => ({
    rectSortingStrategy: vi.fn(),
    SortableContext: ({ children }: { children: ReactNode }) => <div data-testid="sortable-context">{children}</div>,
    sortableKeyboardCoordinates: vi.fn(),
    // What dnd-kit hands a row: pointer, touch and key listeners plus role and tabIndex.
    useSortable: ({ disabled }: { id: string; disabled?: boolean }) => {
        mocks.sortableDisabled.push(Boolean(disabled))
        return {
            attributes: { role: 'button', tabIndex: 0, 'aria-roledescription': 'sortable' },
            listeners: { onPointerDown: mocks.startDrag, onKeyDown: vi.fn(), onTouchStart: vi.fn() },
            setNodeRef: vi.fn(),
            transform: null,
            transition: null,
            isDragging: false,
        }
    },
    verticalListSortingStrategy: vi.fn(),
}))

// Helpers -----------------------------------------------------------------

function setCastApi(partial: Record<string, unknown>) {
    ;(window as unknown as { castApi: Record<string, unknown> }).castApi = {
        readClipboardText: vi.fn().mockResolvedValue(''),
        writeClipboardText: vi.fn().mockResolvedValue(undefined),
        platform: 'darwin',
        ...partial,
    } as unknown as Record<string, unknown>
}

function mockRaf() {
    // Make requestAnimationFrame synchronous so focus helpers run inline.
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
        cb(0)
        return 0 as unknown as number
    })
}

function getTextareas(container: HTMLElement): HTMLTextAreaElement[] {
    return Array.from(container.querySelectorAll('textarea.doc-block')) as HTMLTextAreaElement[]
}

function getRoot(container: HTMLElement): HTMLDivElement {
    const el = container.querySelector('div[tabindex="-1"]') as HTMLDivElement | null
    if (!el) throw new Error('root not found')
    return el
}

function lastDoc(onChange: ReturnType<typeof vi.fn>): LyricDocument {
    return onChange.mock.calls.at(-1)![0] as LyricDocument
}

function lastBlocks(onChange: ReturnType<typeof vi.fn>): Block[] {
    return lastDoc(onChange).blocks
}

function contents(container: HTMLElement): string[] {
    return getTextareas(container).map(area => area.value)
}

function pasteText(area: HTMLTextAreaElement, text: string) {
    fireEvent.paste(area, {
        clipboardData: { getData: (type: string) => (type === 'text' ? text : '') },
    } as unknown as ClipboardEvent)
}

beforeEach(() => {
    setCastApi({})
    mockRaf()
    mocks.startDrag.mockClear()
    mocks.sortableDisabled.length = 0
})

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

// -------------------------------------------------------------------------

describe('DocEditor', () => {
    it('seeds one empty block when initialBlocks is an empty array', () => {
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={[]} onChange={onChange} />)
        const areas = getTextareas(container)
        expect(areas).toHaveLength(1)
        expect(areas[0].value).toBe('')
        // onChange should have been called once with the seeded block (id stable)
        expect(onChange).toHaveBeenCalledTimes(1)
        expect(onChange.mock.calls[0][0].blocks).toHaveLength(1)
        expect(onChange.mock.calls[0][0].blocks[0].content).toBe('')
        expect(onChange.mock.calls[0][0].linesPerSlide).toBe(2)
    })

    it('seeds one empty block when initialBlocks is undefined', () => {
        const { container } = render(<DocEditor onChange={vi.fn()} />)
        expect(getTextareas(container)).toHaveLength(1)
    })

    it('keeps provided blocks when initialBlocks is non-empty', () => {
        const blocks: Block[] = [
            { id: 'a', content: 'first' },
            { id: 'b', content: 'second' },
        ]
        const { container } = render(<DocEditor initialBlocks={blocks} onChange={vi.fn()} />)
        const areas = getTextareas(container)
        expect(areas).toHaveLength(2)
        expect(areas[0].value).toBe('first')
        expect(areas[1].value).toBe('second')
    })

    it('keeps block ids stable across reorder and edits and keeps original id on split first half', async () => {
        // This is a contract test — verifies the public Block shape/id guarantees.
        const initial: Block[] = [{ id: 'keep', content: 'hello world' }]
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={initial} initialLinesPerSlide={1} onChange={onChange} />)
        const area = getTextareas(container)[0]
        // Edit content — id should stay the same
        await act(async () => {
            fireEvent.focus(area)
            fireEvent.change(area, { target: { value: 'hello edited' } })
        })
        const afterEdit = lastBlocks(onChange)
        expect(afterEdit[0].id).toBe('keep')
        expect(afterEdit[0].content).toBe('hello edited')

        // Split at offset 5 — first half keeps original id
        await act(async () => {
            area.focus()
            // caret at 5
            area.setSelectionRange(5, 5)
            fireEvent.keyDown(area, { key: 'Enter', shiftKey: false })
        })
        const afterSplit = lastBlocks(onChange)
        expect(afterSplit).toHaveLength(2)
        expect(afterSplit[0].id).toBe('keep')
        expect(afterSplit[0].content).toBe('hello')
        expect(afterSplit[1].content).toBe(' edited')
        expect(afterSplit[1].id).not.toBe('keep')
    })

    it('focuses the following block at start when Backspace deletes an empty first block', async () => {
        const initial: Block[] = [
            { id: 'first', content: '' },
            { id: 'second', content: 'keep' },
        ]
        const { container } = render(<DocEditor initialBlocks={initial} onChange={vi.fn()} />)
        const areas = getTextareas(container)
        const first = areas[0]

        // Focus first block and place caret at 0
        await act(async () => {
            first.focus()
            first.setSelectionRange(0, 0)
            fireEvent.keyDown(first, { key: 'Backspace' })
        })

        // After deletion, only the second block (still id 'second') should remain
        const remaining = getTextareas(container)
        expect(remaining).toHaveLength(1)
        expect(remaining[0].value).toBe('keep')
        // Focus should have moved to the following block at position 0
        expect(document.activeElement).toBe(remaining[0])
        expect(remaining[0].selectionStart).toBe(0)
        expect(remaining[0].selectionEnd).toBe(0)
    })

    it('splits multi-line paste via native paste event with clipboardData', async () => {
        const initial: Block[] = [{ id: 'a', content: 'hello' }]
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={initial} onChange={onChange} />)
        const area = getTextareas(container)[0]
        area.focus()
        area.setSelectionRange(5, 5) // at end of "hello"

        // two verses: "helloline1" and "line2"
        const clipboardText = 'line1\n\nline2'
        await act(async () => {
            fireEvent.paste(area, {
                clipboardData: {
                    getData: (type: string) => (type === 'text' ? clipboardText : ''),
                },
            } as unknown as ClipboardEvent)
        })

        const last = lastBlocks(onChange)
        expect(last).toHaveLength(2)
        expect(last[0].content).toBe('helloline1')
        expect(last[1].content).toBe('line2')
        expect(last[1].startsVerse).toBe(true)
    })

    it('splits multi-line paste with CRLF and CR normalization into blocks', async () => {
        const initial: Block[] = [{ id: 'a', content: 'hi-' }]
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={initial} onChange={onChange} />)
        const area = getTextareas(container)[0]
        area.focus()
        area.setSelectionRange(3, 3)

        await act(async () => {
            fireEvent.paste(area, {
                clipboardData: {
                    getData: (type: string) => (type === 'text' ? 'a\r\nb\rc' : ''),
                },
            } as unknown as ClipboardEvent)
        })

        // a\r\nb\rc normalizes to a\nb\nc: three lines, grouped two to a slide
        const last = lastBlocks(onChange)
        expect(last.map(b => b.content)).toEqual(['hi-a\nb', 'c'])
        expect(last.every(b => !b.content.includes('\r'))).toBe(true)
    })

    it('never lands a raw U+2028/U+2029 separator in block content on paste', async () => {
        // U+2028 normalizes to \n; trailing newline creates an empty line which is ignored.
        // Result is a single non-empty line 'one' inserted at caret.
        const initial: Block[] = [{ id: 'a', content: '' }]
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={initial} onChange={onChange} />)
        const area = getTextareas(container)[0]
        area.focus()
        area.setSelectionRange(0, 0)

        await act(async () => {
            fireEvent.paste(area, {
                clipboardData: {
                    getData: (type: string) => (type === 'text' ? 'one\u2028' : ''),
                },
            } as unknown as ClipboardEvent)
        })

        const last = lastBlocks(onChange)
        expect(last).toHaveLength(1)
        expect(last[0].content).toBe('one')
        expect(last[0].content).not.toContain('\u2028')
    })

    it('handles readClipboardText rejection gracefully on Cmd+V (does nothing) but logs the failure', async () => {
        const clipboardError = new Error('denied')
        const readClipboardText = vi.fn().mockRejectedValue(clipboardError)
        setCastApi({ readClipboardText })
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
        const initial: Block[] = [{ id: 'a', content: 'hello' }]
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={initial} onChange={onChange} />)
        const callCountBefore = onChange.mock.calls.length
        const area = getTextareas(container)[0]
        area.focus()
        area.setSelectionRange(0, 0)

        await act(async () => {
            fireEvent.keyDown(area, { key: 'v', metaKey: true, ctrlKey: false, altKey: false })
            // allow the rejected promise to settle
            await Promise.resolve()
            await Promise.resolve()
        })

        // No extra onChange beyond the initial mount — the rejected paste is swallowed
        expect(onChange.mock.calls.length).toBe(callCountBefore)
        expect(readClipboardText).toHaveBeenCalled()
        expect(consoleError).toHaveBeenCalledWith('[DocEditor] clipboard failed', clipboardError)
    })

    it('keeps the latest onChange in a ref — replacing onChange identity does not re-fire without block change', async () => {
        const onChangeA = vi.fn()
        const onChangeB = vi.fn()
        const initial: Block[] = [{ id: 'a', content: 'one' }]
        const { container, rerender } = render(<DocEditor initialBlocks={initial} onChange={onChangeA} />)
        expect(onChangeA).toHaveBeenCalledTimes(1)
        expect(onChangeA.mock.calls[0][0].blocks).toHaveLength(1)

        // Rerender with a new onChange identity but same blocks — should NOT fire again
        rerender(<DocEditor initialBlocks={initial} onChange={onChangeB} />)
        expect(onChangeB).not.toHaveBeenCalled()
        expect(onChangeA).toHaveBeenCalledTimes(1)

        // Now mutate blocks — the latest onChange (B) should be called, not A
        const area = getTextareas(container)[0]
        await act(async () => {
            fireEvent.focus(area)
            fireEvent.change(area, { target: { value: 'one edited' } })
        })
        expect(onChangeB).toHaveBeenCalledTimes(1)
        expect(onChangeB.mock.calls[0][0].blocks[0].content).toBe('one edited')
        expect(onChangeA).toHaveBeenCalledTimes(1)
    })

    // --- Block selection clipboard operations ---

    function selectAllViaKeyboard(root: HTMLDivElement) {
        fireEvent.keyDown(root, { key: 'a', metaKey: true, ctrlKey: false, altKey: false })
    }

    function copyViaKeyboard(root: HTMLDivElement) {
        fireEvent.keyDown(root, { key: 'c', metaKey: true, ctrlKey: false, altKey: false })
    }

    function cutViaKeyboard(root: HTMLDivElement) {
        fireEvent.keyDown(root, { key: 'x', metaKey: true, ctrlKey: false, altKey: false })
    }

    it('selects all blocks with Cmd+A when root has focus and copies them joined by a blank line', async () => {
        const writeClipboardText = vi.fn().mockResolvedValue(undefined)
        setCastApi({ writeClipboardText })
        const initial: Block[] = [
            { id: 'a', content: 'first' },
            { id: 'b', content: 'second' },
            { id: 'c', content: 'third' },
        ]
        const { container } = render(<DocEditor initialBlocks={initial} onChange={vi.fn()} />)
        const root = getRoot(container)

        // Ensure no textarea has focus so root handler runs
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        root.focus()
        expect(document.activeElement).toBe(root)

        await act(async () => {
            selectAllViaKeyboard(root)
        })

        // All three rows should be selected
        const selectedCount = container.querySelectorAll('[data-selected="true"]').length
        expect(selectedCount).toBe(3)

        await act(async () => {
            copyViaKeyboard(root)
        })

        expect(writeClipboardText).toHaveBeenCalledTimes(1)
        expect(writeClipboardText).toHaveBeenCalledWith('first\n\nsecond\n\nthird')
        // Copy must preserve document order regardless of selection order
        // (document order is already a,b,c so the join must be in that order)
    })

    it('cuts the selected blocks (copies then deletes) and keeps document order for the copied text', async () => {
        const writeClipboardText = vi.fn().mockResolvedValue(undefined)
        setCastApi({ writeClipboardText })
        const initial: Block[] = [
            { id: 'a', content: 'A' },
            { id: 'b', content: 'B' },
            { id: 'c', content: 'C' },
        ]
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={initial} onChange={onChange} />)
        const root = getRoot(container)

        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        root.focus()

        await act(async () => {
            selectAllViaKeyboard(root)
        })

        // Manually narrow selection to a and c via keyboard? Instead test that cut deletes all selected.
        // For this test, we cut the full selection (a,b,c) -> leaves one empty seed block (deleteSelectedBlocks keeps one)
        await act(async () => {
            cutViaKeyboard(root)
        })

        expect(writeClipboardText).toHaveBeenCalledWith('A\n\nB\n\nC')
        const last = lastBlocks(onChange)
        // Deleting all blocks keeps one empty block
        expect(last).toHaveLength(1)
        expect(last[0].content).toBe('')
    })

    it('logs and keeps the blocks intact when the clipboard write fails on cut', async () => {
        const clipboardError = new Error('write denied')
        const writeClipboardText = vi.fn().mockRejectedValue(clipboardError)
        setCastApi({ writeClipboardText })
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
        const initial: Block[] = [
            { id: 'a', content: 'A' },
            { id: 'b', content: 'B' },
        ]
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={initial} onChange={onChange} />)
        const root = getRoot(container)
        const callCountBefore = onChange.mock.calls.length

        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        root.focus()

        await act(async () => {
            selectAllViaKeyboard(root)
        })

        await act(async () => {
            cutViaKeyboard(root)
            await Promise.resolve()
            await Promise.resolve()
        })

        // A failed clipboard write must not destroy the selected blocks.
        expect(onChange.mock.calls.length).toBe(callCountBefore)
        expect(consoleError).toHaveBeenCalledWith('[DocEditor] clipboard failed', clipboardError)
    })

    it('copy/cut/select-all do not fire when a textarea has focus', async () => {
        const writeClipboardText = vi.fn().mockResolvedValue(undefined)
        setCastApi({ writeClipboardText })
        const initial: Block[] = [
            { id: 'a', content: 'hello' },
            { id: 'b', content: 'world' },
        ]
        const { container } = render(<DocEditor initialBlocks={initial} onChange={vi.fn()} />)
        const firstArea = getTextareas(container)[0]

        // Focus textarea — root handler should bail out for clipboard ops
        firstArea.focus()
        expect(document.activeElement).toBe(firstArea)

        await act(async () => {
            // Fire on the textarea itself — the root handler must bail when
            // the event target is a textarea.
            fireEvent.keyDown(firstArea, { key: 'a', metaKey: true, ctrlKey: false, altKey: false })
        })

        // No selection should have been made (no selected rows)
        const selectedAfterA = container.querySelectorAll('[data-selected="true"]').length
        expect(selectedAfterA).toBe(0)

        // Also copy should not write
        await act(async () => {
            fireEvent.keyDown(firstArea, { key: 'c', metaKey: true, ctrlKey: false, altKey: false })
        })
        expect(writeClipboardText).not.toHaveBeenCalled()
    })

})

// ── Phase 2: imperative handle ──────────────────────────────────────────────

describe('DocEditor imperative handle', () => {
    it('setLinesPerSlide lays the song out again; one undo brings back slides and number, redo repeats it', () => {
        const initial: Block[] = [
            { id: 'a', content: 'one\ntwo' },
            { id: 'b', content: 'three\nfour' },
        ]
        const onChange = vi.fn()
        const ref = createRef<DocEditorHandle>()
        const { container } = render(<DocEditor ref={ref} initialBlocks={initial} onChange={onChange} />)

        act(() => { ref.current!.setLinesPerSlide(1) })
        expect(contents(container)).toEqual(['one', 'two', 'three', 'four'])
        expect(lastDoc(onChange).linesPerSlide).toBe(1)
        expect(lastBlocks(onChange)[0].id).toBe('a')

        const root = getRoot(container)
        fireEvent.keyDown(root, { key: 'z', metaKey: true })
        expect(contents(container)).toEqual(['one\ntwo', 'three\nfour'])
        expect(lastDoc(onChange).linesPerSlide).toBe(2)

        fireEvent.keyDown(root, { key: 'z', metaKey: true, shiftKey: true })
        expect(contents(container)).toHaveLength(4)
        expect(lastDoc(onChange).linesPerSlide).toBe(1)
    })

    it('starts at initialLinesPerSlide', () => {
        const onChange = vi.fn()
        render(<DocEditor initialLinesPerSlide={3} onChange={onChange} />)
        expect(lastDoc(onChange).linesPerSlide).toBe(3)
    })

    it('activateBlock makes a slide active, reports it and leaves keyboard focus alone', () => {
        const onActive = vi.fn()
        const ref = createRef<DocEditorHandle>()
        const { container } = render(<DocEditor ref={ref} initialBlocks={[{ id: 'a', content: 'x' }, { id: 'b', content: 'y' }]} onActiveBlockChange={onActive} />)
        expect(onActive).toHaveBeenLastCalledWith('a')
        const first = getTextareas(container)[0]
        first.focus()

        act(() => { ref.current!.activateBlock('b') })

        expect(onActive).toHaveBeenLastCalledWith('b')
        expect(container.querySelector('[data-block-id="b"]')?.getAttribute('data-active')).toBe('true')
        expect(document.activeElement).toBe(first)
    })

    it('focus puts the caret at the end of the active slide', () => {
        const ref = createRef<DocEditorHandle>()
        const { container } = render(<DocEditor ref={ref} initialBlocks={[{ id: 'a', content: 'hello' }]} />)
        act(() => { ref.current!.focus() })
        const area = getTextareas(container)[0]
        expect(document.activeElement).toBe(area)
        expect(area.selectionStart).toBe(5)
    })
})


// ── Phase 2: undo / redo ────────────────────────────────────────────────────

describe('DocEditor undo/redo', () => {
    beforeEach(() => {
        setCastApi({})
        mockRaf()
    })

    afterEach(() => {
        cleanup()
        vi.restoreAllMocks()
    })

    function pressUndo(root: HTMLDivElement, shift = false) {
        fireEvent.keyDown(root, { key: 'z', metaKey: true, shiftKey: shift, ctrlKey: false, altKey: false })
    }

    it('undo/redo covers split with focus restored to the affected block', async () => {
        const initial: Block[] = [{ id: 'a', content: 'hello world' }]
        const { container } = render(<DocEditor initialBlocks={initial} initialLinesPerSlide={1} onChange={vi.fn()} />)
        const root = getRoot(container)
        const area = getTextareas(container)[0]
        await act(async () => {
            area.focus()
            area.setSelectionRange(5, 5)
            fireEvent.keyDown(area, { key: 'Enter', shiftKey: false })
        })
        expect(getTextareas(container)).toHaveLength(2)

        await act(async () => {
            pressUndo(root)
        })
        let areas = getTextareas(container)
        expect(areas).toHaveLength(1)
        expect(areas[0].value).toBe('hello world')
        // Focus restored to block 'a' at the pre-split caret
        expect(document.activeElement).toBe(areas[0])
        expect(areas[0].selectionStart).toBe(5)

        await act(async () => {
            pressUndo(root, true) // redo
        })
        areas = getTextareas(container)
        expect(areas).toHaveLength(2)
        expect(areas[0].value).toBe('hello')
        expect(areas[1].value).toBe(' world')
    })

    it('coalesces consecutive typing in the same block into one history entry', async () => {
        const initial: Block[] = [{ id: 'a', content: '' }]
        const { container } = render(<DocEditor initialBlocks={initial} onChange={vi.fn()} />)
        const root = getRoot(container)
        const area = getTextareas(container)[0]
        await act(async () => {
            area.focus()
            fireEvent.change(area, { target: { value: 'h' } })
            fireEvent.change(area, { target: { value: 'he' } })
            fireEvent.change(area, { target: { value: 'hel' } })
        })

        await act(async () => {
            pressUndo(root)
        })
        // One undo lands back at the pre-typing state, not one keystroke back
        expect(getTextareas(container)[0].value).toBe('')
    })

    it('typing in different blocks (or after blur) starts a new history entry', async () => {
        const initial: Block[] = [{ id: 'a', content: '' }]
        const { container } = render(<DocEditor initialBlocks={initial} onChange={vi.fn()} />)
        const root = getRoot(container)
        const area = getTextareas(container)[0]
        await act(async () => {
            area.focus()
            fireEvent.change(area, { target: { value: 'first' } })
            area.blur()
            fireEvent.change(area, { target: { value: 'first!' } })
        })

        await act(async () => {
            pressUndo(root)
        })
        expect(getTextareas(container)[0].value).toBe('first')
        await act(async () => {
            pressUndo(root)
        })
        expect(getTextareas(container)[0].value).toBe('')
    })

    it('a 1s pause while typing flushes the coalesced entry', async () => {
        vi.useFakeTimers()
        const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
            cb(0)
            return 0 as unknown as number
        })
        try {
            const initial: Block[] = [{ id: 'a', content: '' }]
            const { container } = render(<DocEditor initialBlocks={initial} onChange={vi.fn()} />)
            const root = getRoot(container)
            const area = getTextareas(container)[0]
            await act(async () => {
                area.focus()
                fireEvent.change(area, { target: { value: 'a' } })
            })
            act(() => {
                vi.advanceTimersByTime(1000)
            })
            await act(async () => {
                fireEvent.change(area, { target: { value: 'ab' } })
            })

            await act(async () => {
                pressUndo(root)
            })
            expect(getTextareas(container)[0].value).toBe('a')
            rafSpy.mockRestore()
        } finally {
            vi.useRealTimers()
        }
    })

    it('removes window drag listeners when unmounted mid-drag', () => {
        const addEventListenerSpy = vi.spyOn(window, 'addEventListener')
        const removeEventListenerSpy = vi.spyOn(window, 'removeEventListener')

        const { container, unmount } = render(<DocEditor initialBlocks={[{ id: 'a', content: 'alpha' }]} onChange={vi.fn()} />)
        const list = screen.getByTestId('doc-list')
        void container

        fireEvent.pointerDown(list, { button: 0, clientX: 10, clientY: 10 })

        const listenerCalls = addEventListenerSpy.mock.calls as Array<[string, EventListenerOrEventListenerObject, ...unknown[]]>
        const pointerMoveCall = listenerCalls.find(([type]) => type === 'pointermove')
        const pointerUpCall = listenerCalls.find(([type]) => type === 'pointerup')

        expect(pointerMoveCall).toBeDefined()
        expect(pointerUpCall).toBeDefined()

        unmount()

        expect(removeEventListenerSpy).toHaveBeenCalledWith('pointermove', pointerMoveCall?.[1])
        expect(removeEventListenerSpy).toHaveBeenCalledWith('pointerup', pointerUpCall?.[1])
    })

    it('undo/redo covers merge and duplicate', async () => {
        const initial: Block[] = [
            { id: 'a', content: 'alpha' },
            { id: 'b', content: 'beta' },
        ]
        const { container } = render(<DocEditor initialBlocks={initial} onChange={vi.fn()} />)
        const root = getRoot(container)
        const areas = getTextareas(container)

        // Merge b into a via Backspace at caret 0
        await act(async () => {
            areas[1].focus()
            areas[1].setSelectionRange(0, 0)
            fireEvent.keyDown(areas[1], { key: 'Backspace' })
        })
        expect(getTextareas(container)).toHaveLength(1)
        expect(getTextareas(container)[0].value).toBe('alpha\nbeta')
        await act(async () => {
            pressUndo(root)
        })
        expect(getTextareas(container)).toHaveLength(2)
        expect(getTextareas(container)[0].value).toBe('alpha')

        // Duplicate via Cmd+D with selection
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        root.focus()
        await act(async () => {
            fireEvent.keyDown(root, { key: 'a', metaKey: true, ctrlKey: false, altKey: false })
            fireEvent.keyDown(root, { key: 'd', metaKey: true, ctrlKey: false, altKey: false })
        })
        expect(getTextareas(container)).toHaveLength(4)
        await act(async () => {
            pressUndo(root)
        })
        expect(getTextareas(container)).toHaveLength(2)
    })

    it('caps history depth so the oldest entries fall off', () => {
        const initial: Block[] = [{ id: 'a', content: '' }]
        const { container } = render(<DocEditor initialBlocks={initial} onChange={vi.fn()} />)
        const root = getRoot(container)
        const area = getTextareas(container)[0]
        // 150 separate typing groups (blur between each forces a new entry)
        for (let i = 0; i < 150; i++) {
            act(() => {
                area.focus()
                fireEvent.change(area, { target: { value: `v${i}` } })
                area.blur()
            })
        }
        // Undoing more than the cap must not throw and must stop at the oldest kept state
        expect(() => {
            for (let i = 0; i < 160; i++) {
                fireEvent.keyDown(root, { key: 'z', metaKey: true, shiftKey: false, ctrlKey: false, altKey: false })
            }
        }).not.toThrow()
    })
})

// ── Phase 2: find & replace ─────────────────────────────────────────────────

describe('DocEditor find & replace', () => {
    function openFind(container: HTMLElement) {
        fireEvent.keyDown(getRoot(container), { key: 'f', metaKey: true, ctrlKey: false, altKey: false })
    }

    const byId = (id: string) => screen.getByTestId(id) as HTMLElement
    const findInput = () => byId('doc-find-input') as HTMLInputElement
    const search = (text: string) => act(() => { fireEvent.change(findInput(), { target: { value: text } }) })
    const status = () => screen.queryByRole('status')?.textContent ?? null
    const pair = (): Block[] => [
        { id: 'a', content: 'hello world' },
        { id: 'b', content: 'say hello' },
    ]

    it('Cmd+F opens the bar on Find with its text selected; again keeps it open and refocuses', () => {
        const { container } = render(<DocEditor initialBlocks={[{ id: 'a', content: 'x' }]} />)
        expect(screen.queryByTestId('doc-find-bar')).toBeNull()
        openFind(container)
        expect(document.activeElement).toBe(findInput())
        search('abc')
        getTextareas(container)[0].focus()
        openFind(container)
        expect(screen.getByTestId('doc-find-bar')).toBeTruthy()
        expect(document.activeElement).toBe(findInput())
        expect(findInput().selectionStart).toBe(0)
        expect(findInput().selectionEnd).toBe(3)
    })

    it('Escape closes only the bar, never reaching the dialog, and returns focus to the toolbar button', () => {
        const outer = vi.fn()
        const { container } = render(<div onKeyDown={outer}><DocEditor initialBlocks={[{ id: 'a', content: 'x' }]} /></div>)
        openFind(container)
        outer.mockClear()
        fireEvent.keyDown(findInput(), { key: 'Escape' })
        expect(screen.queryByTestId('doc-find-bar')).toBeNull()
        expect(outer).not.toHaveBeenCalled()
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Find and replace' }))
    })

    it('shows nothing for an empty box, then the count, "No matches", and steps without leaving the box', () => {
        const onActive = vi.fn()
        const { container } = render(<DocEditor initialBlocks={pair()} onActiveBlockChange={onActive} />)
        openFind(container)
        expect(status()).toBeNull()
        search('hello')
        expect(status()).toBe('2 matches')
        fireEvent.keyDown(findInput(), { key: 'Enter' })
        expect(status()).toBe('1 of 2')
        expect(onActive).toHaveBeenLastCalledWith('a')
        fireEvent.keyDown(findInput(), { key: 'Enter' })
        expect(status()).toBe('2 of 2')
        expect(onActive).toHaveBeenLastCalledWith('b')
        // Wraps, and Shift+Enter goes back
        fireEvent.keyDown(findInput(), { key: 'Enter' })
        expect(status()).toBe('1 of 2')
        fireEvent.keyDown(findInput(), { key: 'Enter', shiftKey: true })
        expect(status()).toBe('2 of 2')
        expect(document.activeElement).toBe(findInput())
        search('zzz')
        expect(status()).toBe('No matches')
    })

    it('highlights every match in the lyrics, the current one brighter', () => {
        const { container } = render(<DocEditor initialBlocks={pair()} />)
        openFind(container)
        search('hello')
        expect(container.querySelectorAll('mark')).toHaveLength(2)
        fireEvent.keyDown(findInput(), { key: 'Enter' })
        const marks = Array.from(container.querySelectorAll('mark'))
        expect(marks[0].className).not.toBe(marks[1].className)
        expect(marks[0].className).toContain('bg-brand-soft-hover')
    })

    it('disables previous, next, Replace and Replace all without matches, and everything while the editor is disabled', () => {
        const { container, rerender } = render(<DocEditor initialBlocks={pair()} />)
        openFind(container)
        const controls = ['doc-find-prev', 'doc-find-next', 'doc-find-replace', 'doc-find-replace-all']
        controls.forEach(id => expect((byId(id) as HTMLButtonElement).disabled).toBe(true))
        search('hello')
        controls.forEach(id => expect((byId(id) as HTMLButtonElement).disabled).toBe(false))
        rerender(<DocEditor initialBlocks={pair()} disabled />)
        const all = [...controls, 'doc-find-match-case', 'doc-find-close', 'doc-find-input', 'doc-replace-input']
        all.forEach(id => expect((byId(id) as HTMLButtonElement).disabled).toBe(true))
    })

    it('match case is pressed when on and changes the count', () => {
        const { container } = render(<DocEditor initialBlocks={[{ id: 'a', content: 'Hello hello' }]} />)
        openFind(container)
        search('hello')
        expect(status()).toBe('2 matches')
        const caseBtn = byId('doc-find-match-case')
        expect(caseBtn.getAttribute('aria-pressed')).toBe('false')
        act(() => { fireEvent.click(caseBtn) })
        expect(caseBtn.getAttribute('aria-pressed')).toBe('true')
        expect(status()).toBe('1 match')
    })

    it('Replace changes the current match and moves to the next; Enter in Replace with does the same', () => {
        const { container } = render(<DocEditor initialBlocks={[{ id: 'a', content: 'cat cat cat' }]} />)
        openFind(container)
        search('cat')
        act(() => { fireEvent.change(byId('doc-replace-input'), { target: { value: 'dog' } }) })
        act(() => { fireEvent.click(byId('doc-find-next')) })
        act(() => { fireEvent.click(byId('doc-find-replace')) })
        expect(getTextareas(container)[0].value).toBe('dog cat cat')
        expect(status()).toBe('1 of 2')
        act(() => { fireEvent.keyDown(byId('doc-replace-input'), { key: 'Enter' }) })
        expect(getTextareas(container)[0].value).toBe('dog dog cat')
        expect(document.activeElement).not.toBe(getTextareas(container)[0])
    })

    it('Replace all changes every match, says how many, and one undo brings them all back', () => {
        const { container } = render(<DocEditor initialBlocks={pair()} />)
        openFind(container)
        search('hello')
        act(() => { fireEvent.change(byId('doc-replace-input'), { target: { value: 'bye' } }) })
        act(() => { fireEvent.click(byId('doc-find-replace-all')) })
        expect(contents(container)).toEqual(['bye world', 'say bye'])
        expect(status()).toBe('2 replaced')

        // The message goes with the next change to the search
        search('bye')
        expect(status()).toBe('2 matches')

        fireEvent.keyDown(getRoot(container), { key: 'z', metaKey: true })
        expect(contents(container)).toEqual(['hello world', 'say hello'])
    })

    it.each(['doc-find-replace-all', 'doc-find-replace'])('%s hands focus to the editor once nothing is left, so ⌘Z and Escape still reach it', (button) => {
        const { container } = render(<DocEditor initialBlocks={[{ id: 'a', content: 'hello' }]} />)
        openFind(container)
        search('hello')
        byId(button).focus()
        act(() => { fireEvent.click(byId(button)) })
        expect(contents(container)).toEqual([''])
        expect(document.activeElement).toBe(getRoot(container))
        fireEvent.keyDown(document.activeElement!, { key: 'z', metaKey: true })
        expect(contents(container)).toEqual(['hello'])
    })
})

// ── Phase 2: duplicate ──────────────────────────────────────────────────────

describe('DocEditor duplicate', () => {
    beforeEach(() => {
        setCastApi({})
        mockRaf()
    })

    afterEach(() => {
        cleanup()
        vi.restoreAllMocks()
    })

    it('Cmd+D with a caret duplicates that block after it and focuses the duplicate', () => {
        const initial: Block[] = [
            { id: 'a', content: 'one' },
            { id: 'b', content: 'two' },
        ]
        const { container } = render(<DocEditor initialBlocks={initial} />)
        const areas = getTextareas(container)
        areas[1].focus()

        fireEvent.keyDown(areas[1], { key: 'd', metaKey: true, ctrlKey: false, altKey: false })

        const after = getTextareas(container)
        expect(after).toHaveLength(3)
        expect(after[1].value).toBe('two')
        expect(after[2].value).toBe('two')
        expect(after[2].id).not.toBe('b') // fresh element for the fresh block id
        expect(document.activeElement).toBe(after[2])
    })

    it('Cmd+D with an active selection duplicates the selected blocks after the last one and selects the duplicates', () => {
        const initial: Block[] = [
            { id: 'a', content: 'A' },
            { id: 'b', content: 'B' },
            { id: 'c', content: 'C' },
        ]
        const { container } = render(<DocEditor initialBlocks={initial} />)
        const root = getRoot(container)
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        root.focus()

        act(() => {
            fireEvent.keyDown(root, { key: 'a', metaKey: true, ctrlKey: false, altKey: false })
        })
        act(() => {
            fireEvent.keyDown(root, { key: 'd', metaKey: true, ctrlKey: false, altKey: false })
        })

        const after = getTextareas(container)
        expect(after.map(a => a.value)).toEqual(['A', 'B', 'C', 'A', 'B', 'C'])
        // Duplicates become the new selection
        expect(container.querySelectorAll('[data-selected="true"]').length).toBeGreaterThanOrEqual(1)
        const selectedValues = Array.from(container.querySelectorAll('[data-selected="true"]'))
            .map(row => row.querySelector('textarea'))
            .filter((el): el is HTMLTextAreaElement => Boolean(el))
            .map(el => el.value)
        expect(selectedValues).toEqual(['A', 'B', 'C'])
    })
})

// ── Phase 2: cross-block caret navigation ───────────────────────────────────

describe('DocEditor cross-block caret navigation', () => {
    beforeEach(() => {
        setCastApi({})
        mockRaf()
    })

    afterEach(() => {
        cleanup()
        vi.restoreAllMocks()
    })

    it('ArrowUp on the first line moves to the previous block with the caret at the end', () => {
        const initial: Block[] = [
            { id: 'a', content: 'first' },
            { id: 'b', content: 'second' },
        ]
        const { container } = render(<DocEditor initialBlocks={initial} />)
        const areas = getTextareas(container)
        act(() => {
            areas[1].focus()
            areas[1].setSelectionRange(0, 0)
            fireEvent.keyDown(areas[1], { key: 'ArrowUp' })
        })
        expect(document.activeElement).toBe(areas[0])
        expect(areas[0].selectionStart).toBe(5)
        expect(areas[0].selectionEnd).toBe(5)
    })

    it('ArrowDown on the last line moves to the next block with the caret at the start', () => {
        const initial: Block[] = [
            { id: 'a', content: 'first' },
            { id: 'b', content: 'second' },
        ]
        const { container } = render(<DocEditor initialBlocks={initial} />)
        const areas = getTextareas(container)
        act(() => {
            areas[0].focus()
            areas[0].setSelectionRange(5, 5)
            fireEvent.keyDown(areas[0], { key: 'ArrowDown' })
        })
        expect(document.activeElement).toBe(areas[1])
        expect(areas[1].selectionStart).toBe(0)
    })

    it('ArrowUp on the first block stays put (no previous block)', () => {
        const initial: Block[] = [
            { id: 'a', content: 'only' },
        ]
        const { container } = render(<DocEditor initialBlocks={initial} />)
        const area = getTextareas(container)[0]
        act(() => {
            area.focus()
            area.setSelectionRange(2, 2)
            fireEvent.keyDown(area, { key: 'ArrowUp' })
        })
        expect(document.activeElement).toBe(area)
    })

    it('Arrow movement inside a multi-line block is untouched when not on the boundary line', () => {
        const initial: Block[] = [
            { id: 'a', content: 'line1\nline2' },
            { id: 'b', content: 'next' },
        ]
        const { container } = render(<DocEditor initialBlocks={initial} />)
        const areas = getTextareas(container)
        act(() => {
            areas[0].focus()
            // Caret mid-value: there IS a newline before the caret, so ArrowUp
            // is normal in-textarea movement and must not jump blocks.
            areas[0].setSelectionRange(8, 8)
            fireEvent.keyDown(areas[0], { key: 'ArrowUp' })
        })
        expect(document.activeElement).toBe(areas[0])
    })
})

describe('DocEditor select-all', () => {
    beforeEach(() => {
        setCastApi({})
        mockRaf()
    })

    afterEach(() => {
        cleanup()
        vi.restoreAllMocks()
    })

    // --- Progressive select-all ---

    it('Cmd+A with a partial text selection keeps native behavior and selects no blocks', async () => {
        const initial: Block[] = [
            { id: 'a', content: 'hello' },
            { id: 'b', content: 'world' },
        ]
        const { container } = render(<DocEditor initialBlocks={initial} onChange={vi.fn()} />)
        const area = getTextareas(container)[0]
        area.focus()
        area.setSelectionRange(1, 3)

        await act(async () => {
            fireEvent.keyDown(area, { key: 'a', metaKey: true, ctrlKey: false, altKey: false })
        })

        expect(container.querySelectorAll('[data-selected="true"]').length).toBe(0)
        expect(document.activeElement).toBe(area)
    })

    it('Cmd+A escalates to selecting all blocks when the block text is already fully selected', async () => {
        const initial: Block[] = [
            { id: 'a', content: 'hello' },
            { id: 'b', content: 'world' },
            { id: 'c', content: 'again' },
        ]
        const { container } = render(<DocEditor initialBlocks={initial} onChange={vi.fn()} />)
        const area = getTextareas(container)[0]
        area.focus()
        area.setSelectionRange(0, area.value.length)

        await act(async () => {
            fireEvent.keyDown(area, { key: 'a', metaKey: true, ctrlKey: false, altKey: false })
        })

        expect(container.querySelectorAll('[data-selected="true"]').length).toBe(3)
        // The textarea must give up focus so block-level shortcuts take over
        expect(document.activeElement).not.toBe(area)
    })

    it('Cmd+A in an empty block escalates immediately', async () => {
        const initial: Block[] = [
            { id: 'a', content: '' },
            { id: 'b', content: 'world' },
        ]
        const { container } = render(<DocEditor initialBlocks={initial} onChange={vi.fn()} />)
        const area = getTextareas(container)[0]
        area.focus()
        area.setSelectionRange(0, 0)

        await act(async () => {
            fireEvent.keyDown(area, { key: 'a', metaKey: true, ctrlKey: false, altKey: false })
        })

        expect(container.querySelectorAll('[data-selected="true"]').length).toBe(2)
    })

    it('block operations do not fire from the find-bar inputs while a selection is active', async () => {
        const onChange = vi.fn()
        const initial: Block[] = [
            { id: 'a', content: 'one' },
            { id: 'b', content: 'two' },
        ]
        const { container } = render(<DocEditor initialBlocks={initial} onChange={onChange} />)
        const root = getRoot(container)

        // Select all blocks, then open find — typing Backspace in the find
        // field must edit the field, not delete the selected blocks.
        root.focus()
        await act(async () => {
            fireEvent.keyDown(root, { key: 'a', metaKey: true, ctrlKey: false, altKey: false })
            fireEvent.keyDown(root, { key: 'f', metaKey: true, ctrlKey: false, altKey: false })
        })
        const findInput = container.querySelector('[data-testid="doc-find-input"]') as HTMLInputElement | null
            ?? container.querySelector('input') as HTMLInputElement
        expect(findInput).toBeTruthy()

        await act(async () => {
            fireEvent.keyDown(findInput, { key: 'Backspace' })
        })

        const last = onChange.mock.calls.at(-1)?.[0]?.blocks as Block[] | undefined
        expect(getTextareas(container)).toHaveLength(2)
        if (last) expect(last).toHaveLength(2)
    })
})

// ── Lyric editor behaviour ──────────────────────────────────────────────────

describe('DocEditor typing', () => {
    function keyDown(area: HTMLTextAreaElement, init: Record<string, unknown>) {
        const event = createEvent.keyDown(area, { bubbles: true, cancelable: true, ...init })
        fireEvent(area, event)
        return event
    }

    it('Return with room on the slide leaves the line break to the textarea', () => {
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={[{ id: 'a', content: 'one' }]} onChange={onChange} />)
        const area = getTextareas(container)[0]
        area.focus()
        area.setSelectionRange(3, 3)
        const event = keyDown(area, { key: 'Enter' })
        expect(event.defaultPrevented).toBe(false)
        expect(lastBlocks(onChange)).toHaveLength(1)
    })

    it('Return on a full slide splits at the caret and drops the empty line it leaves', () => {
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={[{ id: 'a', content: 'one\ntwo' }]} onChange={onChange} />)
        const area = getTextareas(container)[0]
        area.focus()
        area.setSelectionRange(3, 3) // end of "one", a newline follows
        const event = keyDown(area, { key: 'Enter' })
        expect(event.defaultPrevented).toBe(true)
        expect(lastBlocks(onChange).map(b => b.content)).toEqual(['one', 'two'])
        expect(lastBlocks(onChange)[0].id).toBe('a')
        // The caret is at the start of the new slide
        expect(document.activeElement).toBe(getTextareas(container)[1])
        expect(getTextareas(container)[1].selectionStart).toBe(0)
    })

    it('Return on an empty line splits even when the slide has room', () => {
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={[{ id: 'a', content: 'one\n' }]} initialLinesPerSlide={3} onChange={onChange} />)
        const area = getTextareas(container)[0]
        area.focus()
        area.setSelectionRange(4, 4)
        keyDown(area, { key: 'Enter' })
        expect(lastBlocks(onChange).map(b => b.content)).toEqual(['one', ''])
    })

    it('Shift+Return always adds a line', () => {
        const { container } = render(<DocEditor initialBlocks={[{ id: 'a', content: 'one\ntwo' }]} />)
        const area = getTextareas(container)[0]
        area.focus()
        const event = keyDown(area, { key: 'Enter', shiftKey: true })
        expect(event.defaultPrevented).toBe(false)
        expect(getTextareas(container)).toHaveLength(1)
    })

    it('Cmd/Ctrl+Return neither splits nor inserts, and bubbles to whoever saves', () => {
        const outer = vi.fn()
        const onChange = vi.fn()
        const { container } = render(<div onKeyDown={outer}><DocEditor initialBlocks={[{ id: 'a', content: 'one\ntwo' }]} onChange={onChange} /></div>)
        const area = getTextareas(container)[0]
        area.focus()
        area.setSelectionRange(3, 3)
        const calls = onChange.mock.calls.length
        const event = keyDown(area, { key: 'Enter', metaKey: true })
        keyDown(area, { key: 'Enter', ctrlKey: true })
        expect(event.defaultPrevented).toBe(false)
        expect(outer).toHaveBeenCalledTimes(2)
        expect(onChange.mock.calls.length).toBe(calls)
    })

    it('Backspace at the start joins with the slide before on a new line, caret at the join, keeping its verse start', () => {
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={[{ id: 'a', content: 'stone', startsVerse: true }, { id: 'b', content: 'Every' }]} onChange={onChange} />)
        const areas = getTextareas(container)
        areas[1].focus()
        areas[1].setSelectionRange(0, 0)
        fireEvent.keyDown(areas[1], { key: 'Backspace' })
        expect(lastBlocks(onChange)).toEqual([{ id: 'a', content: 'stone\nEvery', startsVerse: true }])
        expect(getTextareas(container)[0].selectionStart).toBe(5)
        expect(container.querySelector('[data-block-id="a"]')?.getAttribute('data-active')).toBe('true')
    })

    it('pastes two verses as slides at the current lines per slide, in one undo step', async () => {
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={[{ id: 'a', content: 'start ', startsVerse: true }, { id: 'z', content: 'tail' }]} initialLinesPerSlide={2} onChange={onChange} />)
        const area = getTextareas(container)[0]
        area.focus()
        area.setSelectionRange(6, 6)
        await act(async () => { pasteText(area, 'a\nb\nc\n\nd\ne') })
        const blocks = lastBlocks(onChange)
        expect(blocks.map(b => b.content)).toEqual(['start a\nb', 'c', 'd\ne', 'tail'])
        expect(blocks[0]).toMatchObject({ id: 'a', startsVerse: true })
        expect(blocks[2].startsVerse).toBe(true)
        // The caret lands at the end of the pasted text
        expect(document.activeElement).toBe(getTextareas(container)[2])
        expect(getTextareas(container)[2].selectionStart).toBe(3)

        fireEvent.keyDown(getRoot(container), { key: 'z', metaKey: true })
        expect(contents(container)).toEqual(['start ', 'tail'])
    })

    it('inserts a single pasted line as is, through Cmd+V as well', async () => {
        setCastApi({ readClipboardText: vi.fn().mockResolvedValue('  one line ') })
        const { container } = render(<DocEditor initialBlocks={[{ id: 'a', content: 'ab' }]} />)
        const area = getTextareas(container)[0]
        area.focus()
        area.setSelectionRange(1, 1)
        await act(async () => {
            fireEvent.keyDown(area, { key: 'v', metaKey: true })
            await Promise.resolve()
            await Promise.resolve()
        })
        expect(getTextareas(container)[0].value).toBe('a  one line b')
    })
})

describe('DocEditor rows and menu', () => {
    async function openMenu(slide: number) {
        const trigger = screen.getByRole('button', { name: `More for slide ${slide}` })
        await act(async () => { fireEvent.click(trigger) })
        return screen.findByRole('menu')
    }

    const three = (): Block[] => [
        { id: 'a', content: 'one\ntwo\nthree' },
        { id: 'b', content: 'four' },
        { id: 'c', content: 'five' },
    ]

    it('shows the Too long badge only for the given ids, and names each textarea', () => {
        const { container } = render(<DocEditor initialBlocks={three()} tooLongIds={new Set(['a'])} />)
        expect(screen.getAllByText('Too long')).toHaveLength(1)
        expect(within(container.querySelector('[data-block-id="a"]') as HTMLElement).getByText('Too long')).toBeTruthy()
        expect(screen.getByLabelText('Slide 2 lyrics')).toBeTruthy()
    })

    it('shows the placeholder and no menu on the only slide of an empty song', () => {
        const { container } = render(<DocEditor />)
        expect(getTextareas(container)[0].placeholder).toBe('Paste or type lyrics')
        expect(screen.queryByRole('button', { name: 'More for slide 1' })).toBeNull()
        cleanup()
        const second = render(<DocEditor initialBlocks={[{ id: 'a', content: '' }, { id: 'b', content: '' }]} />)
        expect(getTextareas(second.container)[1].placeholder).toBe('')
        expect(screen.getByRole('button', { name: 'More for slide 2' })).toBeTruthy()
    })

    it('lists the actions in order', async () => {
        render(<DocEditor initialBlocks={three()} />)
        const menu = await openMenu(2)
        const labels = within(menu).getAllByRole('menuitem').map(item => item.textContent)
        expect(labels.map(l => l?.replace(/(⌘D|Ctrl\+D)$/, ''))).toEqual(['Add slide below', 'Duplicate', 'Split', 'Move up', 'Move down', 'Delete'])
    })

    it('disables Split on a slide that is not too long, and Move up / Move down at the ends', async () => {
        render(<DocEditor initialBlocks={three()} tooLongIds={new Set(['a'])} />)
        const menu = await openMenu(3)
        const item = (name: string) => within(menu).getByRole('menuitem', { name: new RegExp(`^${name}`) })
        expect(item('Split').getAttribute('aria-disabled') ?? item('Split').getAttribute('data-disabled')).not.toBeNull()
        expect(item('Move down').getAttribute('aria-disabled') ?? item('Move down').getAttribute('data-disabled')).not.toBeNull()
        expect(item('Move up').getAttribute('data-disabled')).toBeNull()
    })

    it('Split on a too-long slide makes two, the first keeps the id and stays active; undo restores it', async () => {
        const onChange = vi.fn()
        const onActive = vi.fn()
        const { container } = render(<DocEditor initialBlocks={three()} tooLongIds={new Set(['a'])} onChange={onChange} onActiveBlockChange={onActive} />)
        const menu = await openMenu(1)
        await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: /^Split/ })) })
        const blocks = lastBlocks(onChange)
        expect(blocks.map(b => b.content)).toEqual(['one\ntwo', 'three', 'four', 'five'])
        expect(blocks[0].id).toBe('a')
        expect(onActive).toHaveBeenLastCalledWith('a')
        fireEvent.keyDown(getRoot(container), { key: 'z', metaKey: true })
        expect(contents(container)).toHaveLength(3)
    })

    it('Add slide below, Duplicate, Move and Delete each make one undoable change and the active slide follows', async () => {
        const onChange = vi.fn()
        const onActive = vi.fn()
        const { container } = render(<DocEditor initialBlocks={three()} onChange={onChange} onActiveBlockChange={onActive} />)
        const choose = async (slide: number, name: RegExp) => {
            const menu = await openMenu(slide)
            await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name })) })
        }
        const undo = () => fireEvent.keyDown(getRoot(container), { key: 'z', metaKey: true })

        await choose(2, /^Add slide below/)
        expect(lastBlocks(onChange).map(b => b.content)).toEqual(['one\ntwo\nthree', 'four', '', 'five'])
        expect(onActive).toHaveBeenLastCalledWith(lastBlocks(onChange)[2].id)
        expect(document.activeElement).toBe(getTextareas(container)[2])
        undo()

        await choose(2, /^Duplicate/)
        expect(contents(container)).toEqual(['one\ntwo\nthree', 'four', 'four', 'five'])
        expect(onActive).toHaveBeenLastCalledWith(lastBlocks(onChange)[2].id)
        undo()

        await choose(2, /^Move up/)
        expect(lastBlocks(onChange).map(b => b.id)).toEqual(['b', 'a', 'c'])
        expect(onActive).toHaveBeenLastCalledWith('b')
        undo()
        expect(lastBlocks(onChange).map(b => b.id)).toEqual(['a', 'b', 'c'])

        await choose(2, /^Delete/)
        expect(lastBlocks(onChange).map(b => b.id)).toEqual(['a', 'c'])
        expect(onActive).toHaveBeenLastCalledWith('a')
        undo()
        expect(contents(container)).toHaveLength(3)
    })

    it('Delete on the only slide empties it', async () => {
        const onChange = vi.fn()
        render(<DocEditor initialBlocks={[{ id: 'a', content: 'text' }]} onChange={onChange} />)
        const menu = await openMenu(1)
        await act(async () => { fireEvent.click(within(menu).getByRole('menuitem', { name: /^Delete/ })) })
        expect(lastBlocks(onChange)).toEqual([{ id: 'a', content: '' }])
    })

    it('the toolbar adds a slide below the active one with the caret in it', () => {
        const { container } = render(<DocEditor initialBlocks={three()} />)
        getTextareas(container)[1].focus()
        act(() => { fireEvent.click(screen.getByRole('button', { name: 'Add slide' })) })
        expect(contents(container)).toEqual(['one\ntwo\nthree', 'four', '', 'five'])
        expect(document.activeElement).toBe(getTextareas(container)[2])
    })

    it('Undo and Redo are enabled only when there is something to undo or redo', () => {
        const { container } = render(<DocEditor initialBlocks={three()} />)
        const undoBtn = screen.getByRole('button', { name: 'Undo' }) as HTMLButtonElement
        const redoBtn = screen.getByRole('button', { name: 'Redo' }) as HTMLButtonElement
        expect(undoBtn.disabled).toBe(true)
        expect(redoBtn.disabled).toBe(true)
        act(() => { fireEvent.click(screen.getByRole('button', { name: 'Add slide' })) })
        expect(undoBtn.disabled).toBe(false)
        act(() => { fireEvent.click(undoBtn) })
        expect(contents(container)).toHaveLength(3)
        expect(undoBtn.disabled).toBe(true)
        expect(redoBtn.disabled).toBe(false)
    })

    it('the active slide follows focus, and a deleted active slide passes to its neighbour', () => {
        const onActive = vi.fn()
        const { container } = render(<DocEditor initialBlocks={three()} onActiveBlockChange={onActive} />)
        expect(onActive).toHaveBeenCalledWith('a')
        const areas = getTextareas(container)
        act(() => { areas[2].focus() })
        expect(onActive).toHaveBeenLastCalledWith('c')
        // Backspace in an empty slide removes it
        act(() => { fireEvent.change(areas[2], { target: { value: '' } }) })
        areas[2].setSelectionRange(0, 0)
        act(() => { fireEvent.keyDown(areas[2], { key: 'Backspace' }) })
        expect(onActive).toHaveBeenLastCalledWith('b')
    })
})

describe('DocEditor dragging and selection box', () => {
    const rows = (): Block[] => [
        { id: 'a', content: 'one' },
        { id: 'b', content: 'two' },
        { id: 'c', content: 'three' },
    ]

    it('a row dropped on another moves there as one undo step', () => {
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={rows()} onChange={onChange} />)
        act(() => { mocks.dndProps!.onDragStart({ active: { id: 'c' } } as unknown as DragStartEvent) })
        act(() => { mocks.dndProps!.onDragEnd({ active: { id: 'c' }, over: { id: 'a' } } as unknown as DragEndEvent) })
        expect(lastBlocks(onChange).map(b => b.id)).toEqual(['c', 'a', 'b'])
        fireEvent.keyDown(getRoot(container), { key: 'z', metaKey: true })
        expect(lastBlocks(onChange).map(b => b.id)).toEqual(['a', 'b', 'c'])
    })

    it('a drag start drops the textarea focus and its text selection', async () => {
        const { container } = render(<DocEditor initialBlocks={rows()} />)
        const area = getTextareas(container)[0]
        area.focus()
        area.setSelectionRange(0, 3)
        act(() => { mocks.dndProps!.onDragStart({ active: { id: 'a' } } as unknown as DragStartEvent) })
        // Focus stays inside the editor, or ⌘Z would do nothing after the drop.
        expect(document.activeElement).toBe(getRoot(container))
        expect(area.selectionStart).toBe(area.selectionEnd)
        // Async: the shared sortable order settles a microtask after the drop.
        await act(async () => { mocks.dndProps!.onDragEnd({ active: { id: 'a' }, over: { id: 'c' } } as unknown as DragEndEvent) })
        expect(getTextareas(container).map(el => el.value)).toEqual(['two', 'three', 'one'])
        fireEvent.keyDown(document.activeElement!, { key: 'z', metaKey: true })
        expect(getTextareas(container).map(el => el.value)).toEqual(['one', 'two', 'three'])
    })

    it('a press on a row text can become a drag, but not in the textarea that has the caret', () => {
        const { container } = render(<DocEditor initialBlocks={rows()} />)
        const areas = getTextareas(container)
        fireEvent.pointerDown(areas[0], { button: 0 })
        expect(mocks.startDrag).toHaveBeenCalledTimes(1)
        areas[1].focus()
        fireEvent.pointerDown(areas[1], { button: 0 })
        expect(mocks.startDrag).toHaveBeenCalledTimes(1)
        // The number and padding of the row with the caret still drag
        fireEvent.pointerDown(container.querySelector('[data-block-id="b"]') as HTMLElement, { button: 0 })
        expect(mocks.startDrag).toHaveBeenCalledTimes(2)
    })

    it('a press on More never starts a drag, and rows carry no dnd role or tabindex', () => {
        const { container } = render(<DocEditor initialBlocks={rows()} />)
        fireEvent.pointerDown(screen.getByRole('button', { name: 'More for slide 1' }), { button: 0 })
        expect(mocks.startDrag).not.toHaveBeenCalled()
        const row = container.querySelector('[data-block-id="a"]') as HTMLElement
        expect(row.getAttribute('role')).toBeNull()
        expect(row.hasAttribute('tabindex')).toBe(false)
    })

    it('the selection box starts from empty space in the list, never from a row', () => {
        const { container } = render(<DocEditor initialBlocks={rows()} />)
        const move = () => fireEvent(window, new MouseEvent('pointermove', { clientX: 50, clientY: 60, bubbles: true }))
        const up = () => fireEvent(window, new MouseEvent('pointerup', { bubbles: true }))

        fireEvent.pointerDown(container.querySelector('[data-block-id="a"]') as HTMLElement, { button: 0, clientX: 0, clientY: 0 })
        move()
        up()
        expect(container.querySelectorAll('[data-selected="true"]')).toHaveLength(0)

        fireEvent.pointerDown(screen.getByTestId('doc-list'), { button: 0, clientX: 0, clientY: 0 })
        move()
        up()
        expect(container.querySelectorAll('[data-selected="true"]').length).toBeGreaterThan(0)
    })
})

describe('DocEditor disabled', () => {
    it('locks text, menu, toolbar, dragging and shortcuts', () => {
        const onChange = vi.fn()
        const { container } = render(<DocEditor initialBlocks={[{ id: 'a', content: 'one\ntwo' }, { id: 'b', content: 'x' }]} disabled onChange={onChange} />)
        const areas = getTextareas(container)
        expect(areas.every(a => a.readOnly)).toBe(true)
        expect(screen.queryByRole('button', { name: /^More for slide/ })).toBeNull()
        for (const name of ['Undo', 'Redo', 'Find and replace', 'Add slide']) {
            expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true)
        }
        expect(mocks.sortableDisabled.at(-1)).toBe(true)

        const calls = onChange.mock.calls.length
        areas[0].focus()
        areas[0].setSelectionRange(3, 3)
        fireEvent.keyDown(areas[0], { key: 'Enter' })
        fireEvent.keyDown(getRoot(container), { key: 'a', metaKey: true })
        fireEvent.keyDown(getRoot(container), { key: 'f', metaKey: true })
        expect(onChange.mock.calls.length).toBe(calls)
        expect(container.querySelectorAll('[data-selected="true"]')).toHaveLength(0)
        expect(screen.queryByTestId('doc-find-bar')).toBeNull()
    })
})
