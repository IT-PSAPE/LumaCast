import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { Field, InspectorSection } from '@lumacast/ui';

export type SourcePropertySectionId =
  | 'source' | 'transform' | 'crop' | 'text' | 'text-outline' | 'text-shadow' | 'text-background' | 'color' | 'playback'
  | 'audio' | 'audio-tracks' | 'audio-filters' | 'color-correction' | 'chroma-key';

const STORAGE_KEY = 'lumastream.source-property-sections';
/** Sections most sources never need. The rest start open. */
const CLOSED_AT_FIRST: ReadonlySet<SourcePropertySectionId> = new Set([
  'crop', 'text-outline', 'text-shadow', 'text-background', 'audio-tracks', 'audio-filters', 'color-correction', 'chroma-key',
]);

type Choices = Partial<Record<SourcePropertySectionId, boolean>>;

function readChoices(): Choices {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}');
    return stored && typeof stored === 'object' ? stored as Choices : {};
  } catch {
    return {};
  }
}

const SectionsContext = createContext<{ isOpen: (id: SourcePropertySectionId) => boolean; setOpen: (id: SourcePropertySectionId, open: boolean) => void } | null>(null);

/** Remembers which sections are open, for every source: opening Crop on one camera keeps it open on the next. */
export function SourcePropertySections({ children }: { children: ReactNode }) {
  const [choices, setChoices] = useState(readChoices);
  const value = useMemo(() => ({
    isOpen: (id: SourcePropertySectionId) => choices[id] ?? !CLOSED_AT_FIRST.has(id),
    setOpen: (id: SourcePropertySectionId, open: boolean) => {
      const next = { ...choices, [id]: open };
      setChoices(next);
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    },
  }), [choices]);
  return <SectionsContext.Provider value={value}>{children}</SectionsContext.Provider>;
}

export function SourcePropertySection({ id, title, children }: { id: SourcePropertySectionId; title: string; children: ReactNode }) {
  const sections = useContext(SectionsContext);
  if (!sections) throw new Error('SourcePropertySection must be used inside SourcePropertySections.');
  return (
    <InspectorSection open={sections.isOpen(id)} onOpenChange={(open) => sections.setOpen(id, open)}>
      <InspectorSection.Header>{title}</InspectorSection.Header>
      <InspectorSection.Body>{children}</InspectorSection.Body>
    </InspectorSection>
  );
}

/** A labelled control. Labels share one column, so every control in the panel starts at the same place. */
export function PropertyField({ label, disabled, children }: { label: string; disabled?: boolean; children: ReactNode }) {
  return (
    <Field labelPlacement="inline" size="sm" disabled={disabled} className="min-h-control-md flex-nowrap [&>:nth-child(2)]:min-w-0 [&>:nth-child(2)]:flex-1">
      <Field.Label className="w-20">{label}</Field.Label>
      {children}
    </Field>
  );
}

/** The name of a value inside its box, for fields that share a row and have no room for a label beside them. */
export function FieldPrefix({ children }: { children: ReactNode }) {
  return <span aria-hidden="true" className="pointer-events-none order-first flex shrink-0 select-none items-center text-tertiary">{children}</span>;
}

/** The unit of a value. */
export function FieldSuffix({ children }: { children: ReactNode }) {
  return <span aria-hidden="true" className="pointer-events-none shrink-0 select-none text-tertiary">{children}</span>;
}
