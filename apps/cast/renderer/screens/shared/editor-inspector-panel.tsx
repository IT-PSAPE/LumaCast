import type { ReactNode } from 'react';
import { Button, Panel, ScrollArea } from '@lumacast/ui';
import { InspectorSections } from '../../components/layout/inspector-section';

interface EditorInspectorPanelProps {
  children: ReactNode;
  hasPendingChanges: boolean;
  isPushingChanges: boolean;
  onSave: () => Promise<unknown>;
  region?: string;
}

/** The property panel of every editor: one scrolling list, with the save button held at the bottom while there is something to save. */
export function EditorInspectorPanel({ children, hasPendingChanges, isPushingChanges, onSave, region = 'inspector-panel' }: EditorInspectorPanelProps) {
  return (
    <Panel divider="start" data-ui-region={region}>
      <Panel.Body className="flex flex-col">
        {/* The list is at least as tall as the panel, so an empty message can sit in the middle of it. */}
        <ScrollArea className="min-h-0 flex-1" viewportClassName="flex flex-col *:flex *:shrink-0 *:grow *:flex-col">
          <InspectorSections storageKey="lumacast.property-sections">{children}</InspectorSections>
        </ScrollArea>
      </Panel.Body>
      {hasPendingChanges && (
        <Panel.Footer>
          {/* Saving rejects when what was edited no longer exists (#214). mutatePatch has already reported the
              failure (#221), so absorb the rethrow here. */}
          <Button fullWidth onClick={() => { void onSave().catch(() => undefined); }} disabled={isPushingChanges}>
            {isPushingChanges ? 'Saving…' : 'Save changes'}
          </Button>
        </Panel.Footer>
      )}
    </Panel>
  );
}
