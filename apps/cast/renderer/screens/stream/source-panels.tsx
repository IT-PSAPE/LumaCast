import { EmptyState, ScrollArea } from '@lumacast/ui';
import { PanelErrorBoundary } from '@renderer/components/feedback/panel-error-boundary';
import { SplitPanel } from '@renderer/components/layout/panel-split/split-panel';
import { useStreamSources } from './stream-sources-context';

/** The scene's sources over the property panel of the selected one. Mount it in one place at a time. */
export function SourcePanels({ splitId }: { splitId: string }) {
  const { body, properties } = useStreamSources();
  return (
    <SplitPanel.Panel splitId={splitId} orientation="vertical" className="h-full">
      <SplitPanel.Segment id="stream-sources" defaultSize={170} minSize={96}>{body}</SplitPanel.Segment>
      <SplitPanel.Segment id="stream-properties" fill defaultSize={420} minSize={140}>
        <PanelErrorBoundary region="Property panel">
          {properties
            ? <ScrollArea className="h-full" aria-label="Source properties" viewportProps={{ 'data-shortcut-panel': 'stream-properties', tabIndex: -1 }}>{properties}</ScrollArea>
            : <EmptyState.Root fill><EmptyState.Title>Select a source</EmptyState.Title></EmptyState.Root>}
        </PanelErrorBoundary>
      </SplitPanel.Segment>
    </SplitPanel.Panel>
  );
}
