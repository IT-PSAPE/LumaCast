import { extendTailwindMerge } from 'tailwind-merge';
import { clsx, type ClassValue } from './clsx';

// Teach tailwind-merge the semantic radius scale (theme.css --radius-*), or
// `rounded-control` and `rounded-full` would never override each other.
//
// The `--spacing-*` size tokens (theme.css) are taught the same way, so
// `h-toolbar-lg` and a later `h-auto` or `h-8` override each other instead of
// both surviving. tests/packages/ui/src/cn.test.ts checks every token in the
// theme is listed here.
const SPACING_TOKENS = [
    'icon-sm', 'icon-md', 'icon-lg',
    'width-xs', 'width-sm', 'width-md', 'width-lg', 'width-xl', 'width-2xl', 'empty-state-copy',
    'overlay-sm', 'overlay-md', 'overlay-lg',
    'overlay-height-sm', 'overlay-height-md', 'overlay-height-lg',
    'chrome-title', 'chrome-status', 'toolbar-sm', 'toolbar-md', 'toolbar-lg',
    'row-sm', 'row-md', 'row-lg', 'rating-sm', 'rating-md', 'menu-check', 'badge-md', 'badge-lg',
    'switch-track-width', 'switch-track-height', 'switch-thumb',
    'sidebar-min', 'sidebar-default', 'sidebar-max',
    'indicator-sm', 'indicator-md', 'indicator-thumb', 'indicator-min',
    'scrollbar', 'control-sm', 'control-md', 'control-lg', 'textarea-min',
    'button-sm', 'button-icon-sm', 'button-glyph',
];

// The Figma text styles, so a later `text-body-sm` replaces `text-label-sm`.
const TEXT_TOKENS = [
    'heading-lg', 'heading-md', 'heading-sm', 'body-lg', 'body-md', 'body-sm', 'label-md', 'label-sm', 'caption', 'annotation',
];

const twMerge = extendTailwindMerge({
    extend: { theme: { radius: ['hairline', 'control', 'container', 'surface'], spacing: SPACING_TOKENS, text: TEXT_TOKENS } },
});

export function cn(...inputs: ClassValue[]) {
    return twMerge(clsx(...inputs));
}
