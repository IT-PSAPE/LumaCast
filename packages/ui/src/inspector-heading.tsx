import type { ReactNode } from 'react';
import { Panel } from './panel';
import { Label } from './text';

export interface InspectorHeadingProps {
  icon: ReactNode;
  /** What is selected: its own name, or its kind when it has none. */
  name: string;
  /** Its kind, after its name. */
  type?: string;
  /** Small ghost icon buttons at the right, such as the bin. */
  children?: ReactNode;
}

/** The first row of a property panel: what is selected, and the button that removes it. */
export function InspectorHeading({ icon, name, type, children }: InspectorHeadingProps) {
  return (
    <Panel.Header className="justify-start">
      <span aria-hidden="true" className="flex shrink-0 text-tertiary *:size-icon-md">{icon}</span>
      <Label.sm tone="primary" className="min-w-0 truncate" title={name}>{name}</Label.sm>
      {type && <Label.sm tone="muted" className="shrink-0">{type}</Label.sm>}
      {children && <Panel.HeaderActions>{children}</Panel.HeaderActions>}
    </Panel.Header>
  );
}
