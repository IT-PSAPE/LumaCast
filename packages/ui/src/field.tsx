import { Children, createContext, isValidElement, useContext, useId, type ReactElement, type ReactNode } from 'react';
import { cn } from './cn';
import { Label, Body } from './text';

export type FieldLabelPlacement = 'top' | 'inline' | 'hidden';
export type FieldSize = 'xs' | 'sm' | 'md';

export interface FieldContextValue {
  id: string;
  hintId: string;
  errorId: string;
  labelledBy?: string;
  describedBy?: string;
  invalid: boolean;
  disabled: boolean;
  required: boolean;
  labelPlacement: FieldLabelPlacement;
  size: FieldSize;
}

const FieldContext = createContext<FieldContextValue | null>(null);

export function useFieldContext(): FieldContextValue | undefined {
  return useContext(FieldContext) ?? undefined;
}

export interface FieldProps {
  /** Optional stable id for the control. Generated when omitted. */
  id?: string;
  labelPlacement?: FieldLabelPlacement;
  /** Label text size. `sm` matches the 12px text of small controls; `xs` is the caption over a property panel's controls. */
  size?: FieldSize;
  /** Marks the composed control invalid and links its error message to it. */
  invalid?: boolean;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

function FieldRoot({ id: explicitId, labelPlacement = 'top', size = 'md', invalid = false, required = false, disabled = false, className, children }: FieldProps): ReactElement {
  const generated = useId();
  const id = explicitId ?? generated;
  const errorId = `${id}-error`;
  const hintId = `${id}-hint`;
  const parts = Children.toArray(children);
  const hasComposedLabel = parts.some((part) => isValidElement(part) && part.type === FieldLabel);
  const hasComposedError = parts.some((part) => isValidElement(part) && part.type === FieldError);
  const hasComposedHint = parts.some((part) => isValidElement(part) && part.type === FieldHint);
  const hasError = invalid || hasComposedError;
  const labelledBy = hasComposedLabel ? `${id}-label` : undefined;
  const describedBy = hasComposedError ? errorId : hasComposedHint ? hintId : undefined;
  const context: FieldContextValue = { id, errorId, hintId, labelledBy, describedBy, invalid: hasError, disabled, required, labelPlacement, size };

  // Inline rows wrap so a hint or error takes its own line; a full-width control must share the label's line instead.
  return (
    <FieldContext.Provider value={context}>
      <div data-disabled={disabled ? '' : undefined} data-invalid={hasError ? '' : undefined} className={cn('flex min-w-0 flex-col gap-1', labelPlacement === 'inline' && 'flex-row flex-wrap items-center gap-2 [&>.w-full]:min-w-0 [&>.w-full]:flex-1', className)}>
        {children}
      </div>
    </FieldContext.Provider>
  );
}

export interface FieldLabelProps { children: ReactNode; className?: string }
function FieldLabel({ children, className }: FieldLabelProps): ReactElement {
  const field = useContext(FieldContext);
  if (!field) throw new Error('Field.Label must be rendered inside Field.');
  const Text = field.size === 'md' ? Label.md : Label.sm;
  return (
    <label id={`${field.id}-label`} htmlFor={field.id} className={cn('shrink-0', field.labelPlacement === 'inline' && 'flex items-center', field.labelPlacement === 'hidden' && 'sr-only', field.disabled && 'opacity-50', className)}>
      <Text tone="secondary" className={field.size === 'xs' ? 'text-caption' : undefined}>{children}</Text>{field.required ? <FieldRequired /> : null}
    </label>
  );
}

export interface FieldHintProps { children: ReactNode; className?: string }
function FieldHint({ children, className }: FieldHintProps): ReactElement {
  const field = useContext(FieldContext);
  if (!field) throw new Error('Field.Hint must be rendered inside Field.');
  return <Body.sm id={field.hintId} tone="muted" className={cn('field-hint', field.labelPlacement === 'inline' && 'basis-full', className)}>{children}</Body.sm>;
}

export interface FieldErrorProps { children: ReactNode; className?: string }
function FieldError({ children, className }: FieldErrorProps): ReactElement {
  const field = useContext(FieldContext);
  if (!field) throw new Error('Field.Error must be rendered inside Field.');
  return <Body.sm id={field.errorId} role="alert" tone="error" className={cn('field-error', field.labelPlacement === 'inline' && 'basis-full', className)}>{children}</Body.sm>;
}

function FieldRequired(): ReactElement {
  return <Label.sm aria-hidden="true" tone="error" className="ml-0.5">*</Label.sm>;
}

export const Field = Object.assign(FieldRoot, {
  Label: FieldLabel,
  Hint: FieldHint,
  Error: FieldError,
  Required: FieldRequired,
});
