import type { BrokenBundleReference, BundleBrokenReferenceAction } from '@lumacast/protocol';
import { ToggleGroup, Button } from '@lumacast/ui';

interface BrokenReferenceRowProps {
  reference: BrokenBundleReference;
  action: BundleBrokenReferenceAction | null;
  replacementPath: string | null;
  onActionChange: (source: string, action: BundleBrokenReferenceAction) => void;
  onChooseReplacement: (source: string) => Promise<void>;
}

export function BrokenReferenceRow({
  reference,
  action,
  replacementPath,
  onActionChange,
  onChooseReplacement,
}: BrokenReferenceRowProps) {
  const ownerSummary = [
    ...reference.itemTitles, ...reference.themeNames, ...reference.overlayNames, ...reference.stageNames,
  ].join(', ');

  function handleValueChange(value: string[]) {
    const selected = value[0];
    if (selected === 'replace' || selected === 'remove' || selected === 'leave') {
      onActionChange(reference.source, selected);
    }
  }

  async function handleChooseReplacement() {
    await onChooseReplacement(reference.source);
  }

  return (
    <div className="flex flex-col gap-3 rounded-control border border-primary bg-secondary p-3">
      <div className="flex flex-col gap-1">
        <div className="text-label-sm text-primary">{reference.source}</div>
        <div className="text-body-sm text-tertiary">
          {reference.occurrenceCount} use{reference.occurrenceCount === 1 ? '' : 's'} in {ownerSummary || 'imported deck'}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup aria-label={`Broken reference action for ${reference.source}`} multiple={false} value={action ? [action] : []} onValueChange={handleValueChange}>
          <ToggleGroup.Button value="replace" disabled={reference.elementTypes.length !== 1}>Replace</ToggleGroup.Button>
          <ToggleGroup.Button value="remove">Remove</ToggleGroup.Button>
          <ToggleGroup.Button value="leave">Leave Broken</ToggleGroup.Button>
        </ToggleGroup>

        {reference.elementTypes.length !== 1 && <div className="text-body-sm text-tertiary">Used as both image and video.</div>}

        {action === 'replace' ? (
          <Button variant="ghost" onClick={handleChooseReplacement}>
            {replacementPath ? 'Change File' : 'Choose File'}
          </Button>
        ) : null}
      </div>

      {action === 'replace' ? (
        <div className="text-body-sm text-tertiary">
          {replacementPath ?? 'No replacement file selected.'}
        </div>
      ) : null}
    </div>
  );
}
