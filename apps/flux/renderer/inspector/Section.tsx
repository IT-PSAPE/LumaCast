import type { Recipe } from '@lumacast/photo-model';
import { ArrowCounterClockwise, Button, InspectorSection } from '@lumacast/ui';
import type { ReactNode } from 'react';
import { useSection } from './use-edits';

const NONE: readonly (keyof Recipe)[] = [];

/** A group of settings. Reset is on when something in it was changed. */
export function Section({
  id,
  title,
  keys = NONE,
  own,
  actions,
  children,
}: {
  id: string;
  title: string;
  keys?: readonly (keyof Recipe)[];
  /** For settings that are only a part of a field. */ own?: { changed: boolean; reset: () => void };
  actions?: ReactNode;
  children: ReactNode;
}) {
  const whole = useSection(keys);
  const { changed, reset } = own ?? whole;
  return (
    <InspectorSection id={id}>
      <InspectorSection.Header
        actions={
          <>
            {actions}
            <Button.Icon size="sm" label={`Reset ${title}`} title="Reset" disabled={!changed} onClick={reset}>
              <ArrowCounterClockwise />
            </Button.Icon>
          </>
        }
      >
        {title}
      </InspectorSection.Header>
      <InspectorSection.Body>{children}</InspectorSection.Body>
    </InspectorSection>
  );
}
