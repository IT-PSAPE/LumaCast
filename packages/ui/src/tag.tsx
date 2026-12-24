import type { ReactNode } from 'react';
import { X } from './icons';
import { cv } from './cv';

export type TagSize = 'sm' | 'md' | 'lg';

// Each height leaves 4px around the tag inside a TagInput of the same size.
export const tagVariants = cv({
  base: 'inline-flex min-w-0 max-w-full items-center gap-1 rounded-hairline bg-surface-selected pl-2 text-label-sm text-primary',
  variants: {
    size: { sm: 'h-4', md: 'h-5', lg: 'h-6' },
    removable: { true: 'pr-1', false: 'pr-2' },
  },
  defaultVariants: { size: 'md', removable: false },
});

export interface TagProps {
  size?: TagSize;
  /** Shows the cross. */
  onRemove?: () => void;
  /** Accessible name of the cross, such as `Remove worship`. Required with `onRemove`. */
  removeLabel?: string;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

/** One word or short name that someone added. */
export function Tag({ size = 'md', onRemove, removeLabel, disabled, className, children }: TagProps) {
  return (
    <span className={tagVariants({ size, removable: Boolean(onRemove), className })}>
      <span className="min-w-0 truncate">{children}</span>
      {onRemove ? (
        <button
          type="button"
          aria-label={removeLabel}
          disabled={disabled}
          onClick={onRemove}
          className="grid size-icon-sm shrink-0 cursor-pointer place-items-center rounded-hairline text-tertiary outline-none hover:text-primary focus-visible:ring-1 focus-visible:ring-focus-ring disabled:cursor-not-allowed"
        >
          <X aria-hidden="true" className="size-2.5" />
        </button>
      ) : null}
    </span>
  );
}
