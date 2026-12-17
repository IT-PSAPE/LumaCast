import { cn } from './cn'
import type { ComponentPropsWithoutRef } from "react"

export type TextTone = 'primary' | 'secondary' | 'muted' | 'error';
export type LabelWeight = 'regular' | 'strong';

const toneClasses: Record<TextTone, string> = {
    primary: 'text-primary',
    secondary: 'text-secondary',
    muted: 'text-tertiary',
    error: 'text-error',
};

type ToneProps = { tone?: TextTone };
type BodyProps = ComponentPropsWithoutRef<'p'> & ToneProps;
type LabelProps = ComponentPropsWithoutRef<'span'> & ToneProps & { weight?: LabelWeight };
type HeadingTag = "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
type HeadingProps = ComponentPropsWithoutRef<'h1'> & ToneProps & {
    /** Document level. The size never decides it, so pass it when the default does not fit the page. */
    as?: HeadingTag;
};

function createHeading(baseClass: string, defaultTag: HeadingTag) {
    return ({ as: Tag = defaultTag, children, className, tone, ...props }: HeadingProps) => (
        <Tag className={cn(baseClass, tone && toneClasses[tone], className)} {...props}>{children}</Tag>
    )
}

function createBody(baseClass: string) {
    return ({ children, className, tone, ...props }: BodyProps) => (
        <p className={cn(baseClass, 'min-w-0', tone && toneClasses[tone], className)} {...props}>{children}</p>
    )
}

function createLabel(baseClass: string) {
    return ({ children, className, tone, weight, ...props }: LabelProps) => (
        <span className={cn(baseClass, 'inline-block min-w-0 max-w-full truncate align-bottom', tone && toneClasses[tone], weight === 'strong' && 'font-semibold', className)} {...props}>{children}</span>
    )
}

export function TextBlock({ children, className, ...props }: ComponentPropsWithoutRef<'span'>) {
    return <span className={cn(className)} {...props}>{children}</span>
}

// The Figma text styles: Heading, Body and Label. Caption and Annotation are
// used as classes (`text-caption`, `text-annotation`).
export const Heading = {
    lg: createHeading("text-heading-lg", "h4"),
    md: createHeading("text-heading-md", "h5"),
    sm: createHeading("text-heading-sm", "h6"),
}

export const Body = {
    lg: createBody("text-body-lg"),
    md: createBody("text-body-md"),
    sm: createBody("text-body-sm"),
}

export const Label = {
    md: createLabel("text-label-md"),
    sm: createLabel("text-label-sm"),
}
