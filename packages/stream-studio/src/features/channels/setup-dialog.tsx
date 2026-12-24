import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Lock } from '@phosphor-icons/react';
import { Accordion, Banner, Body, Button, Field, Input, Label, Modal, ScrollArea, Spinner, Switch, cn, useAccordionItem } from '@lumacast/ui';

/** Problems by field, in the order they appear on screen. */
export type SetupProblems = ReadonlyArray<{ field: string; message: string; /** The section that holds the field. */ section?: string }>;

/**
 * Problems stay quiet until the first try to save, then follow the fields: a message goes as soon as its field is
 * right. A problem inside a closed section opens it.
 */
export function useSetupProblems(problems: SetupProblems) {
  const [shown, setShown] = useState(false);
  const [sections, setSections] = useState<string[]>([]);
  const [attempt, setAttempt] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (attempt === 0) return;
    const first = body.current?.querySelector<HTMLElement>('[data-problem]');
    first?.scrollIntoView?.({ block: 'center' });
    first?.querySelector<HTMLElement>('input, button, textarea')?.focus({ preventScroll: true });
  }, [attempt]);
  return {
    body, sections, setSections,
    problem: (field: string) => (shown ? problems.find((item) => item.field === field)?.message : undefined),
    /** True when there is nothing to fix; otherwise shows the first problem. */
    check: (): boolean => {
      if (problems.length === 0) return true;
      setShown(true);
      setSections((open) => [...new Set([...open, ...problems.flatMap((item) => item.section ?? [])])]);
      setAttempt((count) => count + 1);
      return false;
    },
  };
}

export interface SetupFailure { title: string; reason: string }

export interface SetupDialogProps {
  title: string;
  submitLabel: string;
  busyLabel: string;
  busy: boolean;
  /** What is edited is still on its way. */
  loading?: boolean;
  failure: SetupFailure | null;
  /** A second way out of a failure, beside Try Again. */
  failureAction?: ReactNode;
  bodyRef: RefObject<HTMLDivElement | null>;
  onClose(): void;
  onSubmit(): void;
  children?: ReactNode;
}

/** A tall form: the title and the buttons stay, everything between them scrolls. */
export function SetupDialog({ title, submitLabel, busyLabel, busy, loading = false, failure, failureAction, bodyRef, onClose, onSubmit, children }: SetupDialogProps) {
  const failureRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (failure) failureRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [failure]);
  return (
    <Modal open onClose={onClose} closeDisabled={busy} className="max-h-[min(780px,88vh)] w-[min(640px,95vw)]">
      <Modal.Header><Modal.Title>{title}</Modal.Title></Modal.Header>
      <form
        noValidate
        aria-busy={busy || loading || undefined}
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => { event.preventDefault(); if (!busy && !loading) onSubmit(); }}
      >
        <ScrollArea className="flex min-h-0 flex-1 flex-col" viewportClassName="h-auto min-h-0">
          <div ref={bodyRef}>
            {loading ? <div className="flex h-96 items-center justify-center"><Spinner size="md" tone="neutral" label="Loading" /></div> : children}
            {failure ? (
              <div ref={failureRef} className="border-t border-secondary p-4">
                <Banner tone="error"><Banner.Icon /><Banner.Content><Banner.Title>{failure.title}</Banner.Title><Banner.Description>{failure.reason}</Banner.Description></Banner.Content></Banner>
              </div>
            ) : null}
          </div>
        </ScrollArea>
        <Modal.Footer>
          <Button disabled={busy} onClick={onClose}>Cancel</Button>
          {failure && !busy ? failureAction : null}
          <Button type="submit" variant="primary" disabled={busy || loading}>{busy ? busyLabel : failure ? 'Try Again' : submitLabel}</Button>
        </Modal.Footer>
      </form>
    </Modal>
  );
}

/** What every stream or meeting needs, above the sections. */
export function SetupEssentials({ children }: { children: ReactNode }) {
  return <div className="flex min-w-0 flex-col gap-4 p-4">{children}</div>;
}

export function SetupSections({ open, onOpenChange, children }: { open: string[]; onOpenChange(open: string[]): void; children: ReactNode }) {
  return <Accordion variant="bordered" chevron="trailing" inset="dialog" value={open} onValueChange={onOpenChange}>{children}</Accordion>;
}

function SectionHeading({ title, summary }: { title: string; summary: string }) {
  const { open } = useAccordionItem();
  return (
    <span className="flex min-w-0 flex-col gap-1 py-1">
      <Label.md tone="primary">{title}</Label.md>
      {open || !summary ? null : <Body.sm tone="muted">{summary}</Body.sm>}
    </span>
  );
}

/** Closed, a section says what it is set to, so nobody has to open it to check. */
export function SetupSection({ value, title, summary, children }: { value: string; title: string; summary: string; children: ReactNode }) {
  return (
    // The footer draws the rule under the last one.
    <Accordion.Item value={value} className="last:border-b-0">
      <Accordion.Header><SectionHeading title={title} summary={summary} /></Accordion.Header>
      <Accordion.Panel keepMounted className="flex flex-col gap-4 pt-1">{children}</Accordion.Panel>
    </Accordion.Item>
  );
}

function LockedName({ locked, children }: { locked: boolean; children: ReactNode }) {
  return locked ? <span className="inline-flex items-center gap-1">{children}<Lock weight="fill" aria-label="Locked" className="size-icon-sm text-tertiary" /></span> : <>{children}</>;
}

export interface SetupFieldProps {
  label: string;
  required?: boolean;
  locked?: boolean;
  hint?: ReactNode;
  problem?: string;
  className?: string;
  children: ReactNode;
}

/** A label above its control. */
export function SetupField({ label, required, locked = false, hint, problem, className, children }: SetupFieldProps) {
  return (
    <div className={cn('min-w-0', className)} data-problem={problem ? '' : undefined}>
      <Field required={required && !locked} invalid={Boolean(problem)}>
        <Field.Label><LockedName locked={locked}>{label}</LockedName></Field.Label>
        {children}
        {problem ? <Field.Error>{problem}</Field.Error> : hint ? <Field.Hint>{hint}</Field.Hint> : null}
      </Field>
    </div>
  );
}

/** A name and hint on the left, a control on the right. */
export function SetupRow({ label, locked = false, hint, problem, children }: Omit<SetupFieldProps, 'required' | 'className'>) {
  return (
    <div data-problem={problem ? '' : undefined}>
      <Field invalid={Boolean(problem)} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1">
        <Field.Label className={cn('col-start-1', problem || hint ? 'self-end' : 'self-center')}><LockedName locked={locked}>{label}</LockedName></Field.Label>
        {problem ? <Field.Error className="col-start-1 self-start">{problem}</Field.Error> : hint ? <Field.Hint className="col-start-1 self-start">{hint}</Field.Hint> : null}
        <div className={cn('col-start-2 row-start-1 flex justify-end', problem || hint ? 'row-span-2' : undefined)}>{children}</div>
      </Field>
    </div>
  );
}

/** Wide enough for the longest choice, and the same for every row. */
export const ROW_CONTROL = 'w-60';

export function SetupSwitch({ label, hint, locked, checked, disabled, onChange }: { label: string; hint: string; locked?: boolean; checked: boolean; disabled: boolean; onChange(checked: boolean): void }) {
  return <SetupRow label={label} hint={hint} locked={locked}><Switch checked={checked} disabled={disabled || locked} onCheckedChange={onChange} /></SetupRow>;
}

/** The date and the time of one wall-clock value, as two fields of the caller's grid. */
export function SetupStart({ value, disabled, locked = false, lockedHint, required = true, problem, onChange }: {
  value: string; disabled: boolean; locked?: boolean; lockedHint?: string; required?: boolean; problem?: string; onChange(value: string): void;
}) {
  const [date = '', time = ''] = value.split('T');
  return (
    <>
      <SetupField label="Start date" required={required} locked={locked} problem={problem} hint={locked ? lockedHint : undefined}>
        <Input type="date" className="w-full" disabled={disabled || locked} value={date} onChange={(event) => onChange(`${event.target.value}T${time}`)} />
      </SetupField>
      <SetupField label="Start time" required={required} locked={locked} hint={locked ? lockedHint : undefined}>
        <Input type="time" className="w-full" disabled={disabled || locked} value={time} onChange={(event) => onChange(`${date}T${event.target.value.slice(0, 5)}`)} />
      </SetupField>
    </>
  );
}
