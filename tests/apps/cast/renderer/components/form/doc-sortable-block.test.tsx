import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { SortableBlock, type SortableBlockProps } from '../../../../../../apps/cast/renderer/components/form/doc-sortable-block'
import type { Block } from '../../../../../../apps/cast/renderer/components/form/doc-editor'

const mocks = vi.hoisted(() => ({ startDrag: vi.fn() }))

vi.mock('@dnd-kit/sortable', () => ({
    useSortable: () => ({
        attributes: { role: 'button', tabIndex: 0 },
        listeners: { onPointerDown: mocks.startDrag, onKeyDown: vi.fn() },
        setNodeRef: vi.fn(),
        transform: null,
        transition: null,
        isDragging: false,
    }),
}))

function fireComposingKeyDown(target: HTMLElement, key: string, extra: Record<string, unknown> = {}) {
    const event = createEvent.keyDown(target, { key, bubbles: true, cancelable: true, ...extra })
    // jsdom's KeyboardEvent may ignore isComposing in init, so force-define it.
    Object.defineProperty(event, 'isComposing', { value: true, configurable: true })
    // React exposes the DOM event as e.nativeEvent, so the same flag must be visible there.
    // In createEvent's DOM event, nativeEvent is the event itself once fired — defining
    // isComposing on the DOM event suffices, but we also define on any nativeEvent wrapper
    // for robustness.
    Object.defineProperty(event, 'nativeEvent', {
        value: event,
        configurable: true,
    })
    fireEvent(target, event)
}

function setCastApi(partial: Record<string, unknown>) {
    ;(window as unknown as { castApi: Record<string, unknown> }).castApi = {
        readClipboardText: vi.fn().mockResolvedValue(''),
        writeClipboardText: vi.fn().mockResolvedValue(undefined),
        ...partial,
    } as unknown as Record<string, unknown>
}

function mockRaf() {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
        cb(0)
        return 0 as unknown as number
    })
}

beforeEach(() => {
    setCastApi({})
    mockRaf()
})

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

type Handlers = {
    onUpdate: ReturnType<typeof vi.fn>
    onEnter: ReturnType<typeof vi.fn>
    onBackspaceAtStart: ReturnType<typeof vi.fn>
    onPaste: ReturnType<typeof vi.fn>
    onCaretExit: ReturnType<typeof vi.fn>
    onTextareaBlur: ReturnType<typeof vi.fn>
    onAction: ReturnType<typeof vi.fn>
    onActivate: ReturnType<typeof vi.fn>
}

function renderBlock(overrides: Partial<Handlers & {
    block: Block
    isActive: boolean
    isTooLong: boolean
    canSplit: boolean
    canMoveUp: boolean
    canMoveDown: boolean
    isOnlyEmpty: boolean
    disabled: boolean
}> = {}) {
    const handlers: Handlers = {
        onUpdate: overrides.onUpdate ?? vi.fn(),
        onEnter: overrides.onEnter ?? vi.fn(() => false),
        onBackspaceAtStart: overrides.onBackspaceAtStart ?? vi.fn(),
        onPaste: overrides.onPaste ?? vi.fn(),
        onCaretExit: overrides.onCaretExit ?? vi.fn(() => false),
        onTextareaBlur: overrides.onTextareaBlur ?? vi.fn(),
        onAction: overrides.onAction ?? vi.fn(),
        onActivate: overrides.onActivate ?? vi.fn(),
    }
    const block: Block = overrides.block ?? { id: 'b1', content: 'hello world' }
    const utils = render(
        <SortableBlock
            index={0}
            block={block}
            isActive={overrides.isActive ?? false}
            isSelected={false}
            isTooLong={overrides.isTooLong ?? false}
            canSplit={overrides.canSplit ?? false}
            canMoveUp={overrides.canMoveUp ?? true}
            canMoveDown={overrides.canMoveDown ?? true}
            isOnlyEmpty={overrides.isOnlyEmpty ?? false}
            disabled={overrides.disabled ?? false}
            dragDisabled={false}
            registerRow={vi.fn()}
            registerContent={vi.fn()}
            onSelectAllBlocks={vi.fn()}
            onTextareaFocus={vi.fn()}
            {...(handlers as unknown as Pick<SortableBlockProps, keyof Handlers>)}
        />,
    )
    const textarea = utils.container.querySelector('textarea.doc-block') as HTMLTextAreaElement
    if (!textarea) throw new Error('textarea not found')
    return { ...utils, textarea, ...handlers }
}

function paste(textarea: HTMLTextAreaElement, text: string) {
    fireEvent.paste(textarea, {
        clipboardData: { getData: (type: string) => (type === 'text' ? text : '') },
    } as unknown as ClipboardEvent)
}

async function cmdV(textarea: HTMLTextAreaElement) {
    await act(async () => {
        fireEvent.keyDown(textarea, { key: 'v', metaKey: true, ctrlKey: false, altKey: false })
        await Promise.resolve()
        await Promise.resolve()
    })
}

describe('SortableBlock', () => {
    afterEach(() => { mocks.startDrag.mockClear() })

    it('asks the editor about Enter and prevents the newline only when it handled it', () => {
        const onEnter = vi.fn(() => true)
        const { textarea } = renderBlock({ block: { id: 'b1', content: 'abcd' }, onEnter })
        textarea.focus()
        textarea.setSelectionRange(1, 3)
        const event = createEvent.keyDown(textarea, { key: 'Enter', bubbles: true, cancelable: true })
        fireEvent(textarea, event)
        expect(onEnter).toHaveBeenCalledWith('b1', 1, 3)
        expect(event.defaultPrevented).toBe(true)

        onEnter.mockReturnValue(false)
        const second = createEvent.keyDown(textarea, { key: 'Enter', bubbles: true, cancelable: true })
        fireEvent(textarea, second)
        expect(second.defaultPrevented).toBe(false)
    })

    it('leaves Enter alone while IME is composing, with Shift, and with Cmd/Ctrl (save shortcut)', () => {
        const onEnter = vi.fn(() => true)
        const { textarea } = renderBlock({ onEnter })
        textarea.focus()
        fireComposingKeyDown(textarea, 'Enter')
        for (const init of [{ shiftKey: true }, { metaKey: true }, { ctrlKey: true }]) {
            const event = createEvent.keyDown(textarea, { key: 'Enter', bubbles: true, cancelable: true, ...init })
            fireEvent(textarea, event)
            expect(event.defaultPrevented).toBe(false)
        }
        expect(onEnter).not.toHaveBeenCalled()
    })

    it('reports Backspace at the start to the editor, but not while composing', () => {
        const onBackspaceAtStart = vi.fn()
        const { textarea } = renderBlock({ block: { id: 'b1', content: 'keep' }, onBackspaceAtStart })
        textarea.focus()
        textarea.setSelectionRange(0, 0)
        fireComposingKeyDown(textarea, 'Backspace')
        expect(onBackspaceAtStart).not.toHaveBeenCalled()
        fireEvent.keyDown(textarea, { key: 'Backspace' })
        expect(onBackspaceAtStart).toHaveBeenCalledWith('b1')
    })

    it('sends native paste and Cmd+V through the same onPaste with the raw text and selection', async () => {
        const onPaste = vi.fn()
        const readClipboardText = vi.fn().mockResolvedValue('x\r\ny')
        setCastApi({ readClipboardText })
        const { textarea } = renderBlock({ block: { id: 'b1', content: 'before-after' }, onPaste })
        textarea.focus()
        textarea.setSelectionRange(6, 7)

        paste(textarea, 'line1\n\nline2')
        expect(onPaste).toHaveBeenLastCalledWith('b1', 'line1\n\nline2', 6, 7)

        await cmdV(textarea)
        expect(onPaste).toHaveBeenLastCalledWith('b1', 'x\r\ny', 6, 7)
        expect(onPaste).toHaveBeenCalledTimes(2)
    })

    it('stops the native paste insert, and does nothing for empty clipboard text', async () => {
        const onPaste = vi.fn()
        const { textarea } = renderBlock({ onPaste })
        const event = createEvent.paste(textarea, { clipboardData: { getData: () => 'a' } } as unknown as ClipboardEventInit)
        fireEvent(textarea, event)
        expect(event.defaultPrevented).toBe(true)
        onPaste.mockClear()
        paste(textarea, '')
        await cmdV(textarea)
        expect(onPaste).not.toHaveBeenCalled()
    })

    it('logs and ignores a failed clipboard read on Cmd+V', async () => {
        const error = new Error('fail')
        setCastApi({ readClipboardText: vi.fn().mockRejectedValue(error) })
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
        const onPaste = vi.fn()
        const { textarea } = renderBlock({ onPaste })
        await cmdV(textarea)
        expect(onPaste).not.toHaveBeenCalled()
        expect(consoleError).toHaveBeenCalledWith('[DocEditor] clipboard failed', error)
    })

    it('reports typing with the slide id', () => {
        const onUpdate = vi.fn()
        const { textarea } = renderBlock({ block: { id: 'b1', content: '' }, onUpdate })
        fireEvent.change(textarea, { target: { value: 'typed' } })
        expect(onUpdate).toHaveBeenLastCalledWith('b1', 'typed')
    })

    it('fires onTextareaBlur when the textarea blurs', () => {
        const onTextareaBlur = vi.fn()
        const { textarea } = renderBlock({ onTextareaBlur })
        textarea.focus()
        fireEvent.blur(textarea)
        expect(onTextareaBlur).toHaveBeenCalledTimes(1)
    })

    it('does nothing from the keyboard while disabled, and the text is read-only', () => {
        const onEnter = vi.fn(() => true)
        const onPaste = vi.fn()
        const { textarea } = renderBlock({ disabled: true, onEnter, onPaste })
        expect(textarea.readOnly).toBe(true)
        textarea.focus()
        fireEvent.keyDown(textarea, { key: 'Enter' })
        paste(textarea, 'a\nb')
        expect(onEnter).not.toHaveBeenCalled()
        expect(onPaste).not.toHaveBeenCalled()
        expect(screen.queryByRole('button', { name: 'More for slide 1' })).toBeNull()
    })

    it('shows the Too long badge only when told to', () => {
        const { rerender, container } = renderBlock({ isTooLong: false })
        expect(screen.queryByText('Too long')).toBeNull()
        cleanup()
        renderBlock({ isTooLong: true })
        expect(screen.getByText('Too long')).toBeTruthy()
        void rerender
        void container
    })

    it('names the textarea and More after the slide number, and keeps More\'s space when it is hidden', () => {
        const { container } = renderBlock({ isOnlyEmpty: true, block: { id: 'b1', content: '' } })
        expect(screen.getByLabelText('Slide 1 lyrics')).toBeTruthy()
        expect(screen.queryByRole('button', { name: 'More for slide 1' })).toBeNull()
        expect(container.querySelector('[data-no-drag]')).toBeTruthy()
        expect((container.querySelector('textarea') as HTMLTextAreaElement).placeholder).toBe('Paste or type lyrics')
    })

    it('marks the row active, and draws only pointer listeners from dnd-kit', () => {
        const { container } = renderBlock({ isActive: true })
        const row = container.querySelector('[data-block-id="b1"]') as HTMLElement
        expect(row.getAttribute('data-active')).toBe('true')
        expect(row.getAttribute('role')).toBeNull()
        expect(row.hasAttribute('tabindex')).toBe(false)
        fireEvent.keyDown(row, { key: ' ' })
        expect(mocks.startDrag).not.toHaveBeenCalled()
        fireEvent.pointerDown(row, { button: 0 })
        expect(mocks.startDrag).toHaveBeenCalledTimes(1)
    })

    it('does not start a drag from a press in the textarea that has the caret, or from More', () => {
        const { textarea } = renderBlock({})
        fireEvent.pointerDown(textarea, { button: 0 })
        expect(mocks.startDrag).toHaveBeenCalledTimes(1)
        textarea.focus()
        fireEvent.pointerDown(textarea, { button: 0 })
        expect(mocks.startDrag).toHaveBeenCalledTimes(1)
        fireEvent.pointerDown(screen.getByRole('button', { name: 'More for slide 1' }), { button: 0 })
        expect(mocks.startDrag).toHaveBeenCalledTimes(1)
    })

    it('activates the slide when its More menu opens', async () => {
        const onActivate = vi.fn()
        renderBlock({ onActivate })
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'More for slide 1' })) })
        expect(onActivate).toHaveBeenCalledWith('b1')
    })
})

describe('SortableBlock caret navigation', () => {
    function fireKeyDown(target: HTMLElement, init: Record<string, unknown>) {
        const event = createEvent.keyDown(target, { key: 'ArrowUp', bubbles: true, cancelable: true, ...init })
        fireEvent(target, event)
        return event
    }

    it('ArrowUp / ArrowDown on the boundary line call onCaretExit and preventDefault when handled', () => {
        const onCaretExit = vi.fn(() => true)
        const { textarea } = renderBlock({ block: { id: 'b1', content: 'hello' }, onCaretExit })
        textarea.focus()
        textarea.setSelectionRange(2, 2)
        expect(fireKeyDown(textarea, { key: 'ArrowUp' }).defaultPrevented).toBe(true)
        expect(onCaretExit).toHaveBeenCalledWith('b1', 'up')
        textarea.setSelectionRange(5, 5)
        expect(fireKeyDown(textarea, { key: 'ArrowDown' }).defaultPrevented).toBe(true)
        expect(onCaretExit).toHaveBeenLastCalledWith('b1', 'down')
    })

    it('does not preventDefault when there is no neighbour', () => {
        const { textarea } = renderBlock({ block: { id: 'b1', content: 'hello' }, onCaretExit: vi.fn(() => false) })
        textarea.focus()
        textarea.setSelectionRange(0, 0)
        expect(fireKeyDown(textarea, { key: 'ArrowUp' }).defaultPrevented).toBe(false)
    })

    it('leaves movement inside a multi-line slide alone, and skips it while composing', () => {
        const onCaretExit = vi.fn(() => true)
        const { textarea } = renderBlock({ block: { id: 'b1', content: 'line1\nline2' }, onCaretExit })
        textarea.focus()
        textarea.setSelectionRange(8, 8)
        fireKeyDown(textarea, { key: 'ArrowUp' })
        textarea.setSelectionRange(3, 3)
        fireKeyDown(textarea, { key: 'ArrowDown' })
        textarea.setSelectionRange(0, 0)
        fireComposingKeyDown(textarea, 'ArrowUp')
        expect(onCaretExit).not.toHaveBeenCalled()
    })
})
