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
type ParagraphProps = ComponentPropsWithoutRef<'p'> & ToneProps;
type LabelProps = ComponentPropsWithoutRef<'span'> & ToneProps & { weight?: LabelWeight };
type HeadingTag = "h1" | "h2" | "h3" | "h4" | "h5" | "h6"

function createHeading(tag: HeadingTag, baseClass: string) {
    return ({ children, className, tone, ...props }: ComponentPropsWithoutRef<typeof tag> & ToneProps) => {
        const Tag = tag
        return <Tag className={cn(baseClass, tone && toneClasses[tone], className)} {...props}>{children}</Tag>
    }
}

function createParagraph(baseClass: string) {
    return ({ children, className, tone, ...props }: ParagraphProps) => (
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

export const Title = {
    h1: createHeading("h1", "title-h1"),
    h2: createHeading("h2", "title-h2"),
    h3: createHeading("h3", "title-h3"),
    h4: createHeading("h4", "title-h4"),
    h5: createHeading("h5", "title-h5"),
    h6: createHeading("h6", "title-h6"),
}

export const Paragraph = {
    lg: createParagraph("paragraph-lg"),
    bg: createParagraph("paragraph-bg"),
    md: createParagraph("paragraph-md"),
    sm: createParagraph("paragraph-sm"),
    xs: createParagraph("paragraph-xs"),
}

export const Label = {
    lg: createLabel("label-lg"),
    bg: createLabel("label-bg"),
    md: createLabel("label-md"),
    sm: createLabel("label-sm"),
    xs: createLabel("label-xs"),
}
