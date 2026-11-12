import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react"
import { cn, Input } from '@lumacast/ui'

type RenameFieldProps = {
    value: string
    onValueChange: (next: string) => void
    enabled?: boolean
    className?: string
    /** Accessible name of the input shown while renaming. */
    label?: string
}

export type RenameFieldHandle = {
    startEditing: () => void
    stopEditing: () => void
}

export const RenameField = forwardRef<RenameFieldHandle, RenameFieldProps>(function RenameField(
    { value, onValueChange, enabled = true, className, label = 'Name' },
    forwardedRef,
) {
    const [isEditing, setIsEditing] = useState(false)
    const [draft, setDraft] = useState(value)
    const inputRef = useRef<HTMLInputElement | null>(null)
    // Set once the edit is committed or cancelled, so the blur that fires while the
    // input unmounts cannot commit a draft that was just discarded.
    const settledRef = useRef(false)

    useImperativeHandle(forwardedRef, () => ({
        startEditing: () => {
            if (!enabled) return
            setDraft(value)
            setIsEditing(true)
        },
        stopEditing: () => { settledRef.current = true; setIsEditing(false) },
    }), [enabled, value])

    useEffect(() => {
        if (!isEditing) setDraft(value)
    }, [value, isEditing])

    useEffect(() => {
        if (!isEditing) return
        settledRef.current = false
        const el = inputRef.current
        if (!el) return
        el.focus()
        el.select()
    }, [isEditing])

    const commit = (): void => {
        if (settledRef.current) return
        settledRef.current = true
        const next = draft.trim()
        if (next && next !== value) {
            onValueChange(next)
        } else {
            setDraft(value)
        }
        setIsEditing(false)
    }

    const cancel = (): void => {
        settledRef.current = true
        setDraft(value)
        setIsEditing(false)
    }

    const handleClick = (event: MouseEvent<HTMLInputElement>): void => {
        // While editing, clicks belong to the input (cursor placement, selection).
        event.stopPropagation()
    }

    const handleDisplayDoubleClick = (event: MouseEvent<HTMLSpanElement>): void => {
        // Double-click is a pointer shortcut into the explicit rename mode; the
        // keyboard path is the item's Rename command (renameRef.startEditing()).
        if (!enabled) return
        event.stopPropagation()
        event.preventDefault()
        setDraft(value)
        setIsEditing(true)
    }

    const handlePointerDown = (event: PointerEvent<HTMLInputElement>): void => {
        // The surrounding row may be a drag activator (SortableList). While
        // editing, the pointer belongs to the text field — otherwise dragging
        // across the text to select it would start a reorder. dnd-kit listens
        // on pointerdown, so the mousedown handler above does not cover this.
        event.stopPropagation()
    }

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
        // Space and Enter are dnd-kit's keyboard drag activators, and they
        // reach the row by bubbling out of this input. While editing they are
        // text input (and Enter is a commit), never a lift.
        if (event.key === " " || event.key === "Enter") event.stopPropagation()
        if (event.key === "Enter") {
            event.preventDefault()
            commit()
        } else if (event.key === "Escape") {
            event.preventDefault()
            cancel()
        }
    }

    // Resting state is plain text, not a read-only input: a row that is itself the
    // interactive element must not contain another one. The input exists only
    // while renaming (an explicit mode), and is named.
    if (!isEditing) {
        return (
            <span
                data-rename-field="display"
                title={value}
                className={cn("block w-full min-w-0 truncate text-left", enabled ? "cursor-pointer" : "cursor-default", className)}
                onDoubleClick={handleDisplayDoubleClick}
            >
                {value}
            </span>
        )
    }

    return (
        // No `type` prop: Base UI's <Input> renders a bare <input>, and the
        // e2e suite scopes rename edits through `input:not([type])`.
        <Input
            ref={inputRef}
            aria-label={label}
            data-rename-field="input"
            className={cn( "m-0 w-full min-w-0 appearance-none truncate rounded-none border-0 bg-transparent p-0 outline-none hover:bg-transparent focus:outline-none ring-1 ring-brand cursor-text", className)}
            value={draft}
            onBlur={commit}
            onChange={(event) => setDraft(event.target.value)}
            onClick={handleClick}
            onKeyDown={handleKeyDown}
            onPointerDown={handlePointerDown}
        />
    )
})

// Force every text-rendering property on the <input> to inherit from the surrounding
// typography (Label.sm, Paragraph.sm, etc.). Tailwind preflight inherits most of these
// for form controls, but inline `style` beats UA + author CSS at any specificity, so
// the input renders text with byte-identical metrics to the parent typography.
// const inheritedTextStyle = {
//     boxSizing: "border-box" as const,
//     color: "inherit",
//     font: "inherit",
//     fontFeatureSettings: "inherit",
//     fontVariationSettings: "inherit",
//     letterSpacing: "inherit",
//     lineHeight: "inherit",
//     textAlign: "left" as const,
//     textIndent: "inherit",
//     textTransform: "inherit" as const,
//     verticalAlign: "baseline",
//     whiteSpace: "inherit" as const,
// }
