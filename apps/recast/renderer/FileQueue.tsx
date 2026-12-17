import { ArrowRight, ArrowSquareOut, CaretDown, CheckCircle, DotsThree, MinusCircle, WarningCircle, X } from '@phosphor-icons/react';
import { Accordion, Button, Checkbox, DropdownMenu, Label, ListRow, Panel, Paragraph, ScrollArea, Spinner, Tooltip, cn, type MenuEntry } from '@lumacast/ui';
import { useRef } from 'react';
import { formats } from '../shared/formats';
import { categoryIcons } from './icons';
import { choicesFor, formatBytes, metadata, needsEdit, settingsFor, unavailable, type QueueItem } from './model';
import { conversionOptionsSummary, FormatSelect, hasConversionOptions, hasQuality, invalidSettings, OutputSettings, withFormat } from './OutputSettings';
import { workspaceLabels } from './Workspaces';
import type { useWorkbench } from './useWorkbench';

export type Workbench = ReturnType<typeof useWorkbench>;

function FileRow({ item, work, select, remove, register, expandedId, onExpand }: {
  item: QueueItem; work: Workbench; select: () => void; remove: () => void; register: (element: HTMLElement | null) => void;
  expandedId?: string; onExpand: (id: string | undefined) => void;
}) {
  const rowSurface = useRef<HTMLElement | null>(null);
  const optionsButton = useRef<HTMLButtonElement>(null);
  const { file } = item;
  const { mode, busy } = work;
  const isConvert = mode === 'convert';
  const selectable = !isConvert && mode !== 'archive';
  const result = work.resultFor(item);
  const draft = mode === 'archive' ? work.archive : settingsFor(item, mode);
  const why = unavailable(file, mode, work.configuration.tools);
  const error = result?.state === 'error' ? result.message : undefined;
  const invalid = draft && !why && invalidSettings(item, mode, draft);
  const output = result?.state === 'done' && !(mode === 'archive' && draft?.format === 'zip') ? result.outputs[0] : undefined;
  const included = !why && !item.excluded;
  const Icon = categoryIcons[file.category];
  const noEdit = mode === 'edit' && !why && needsEdit(item);
  const format = draft && formats[draft.format];
  const destination = mode === 'archive' && draft?.format === 'zip' ? 'ZIP archive' : format;
  const plan = why ? 'Skipped' : item.excluded ? 'Excluded' : invalid ? 'Check settings' :
    noEdit ? 'No edits yet' : destination;
  const source = file.extension.toUpperCase() || 'File';
  const editPlan = [];
  if (mode === 'edit' && draft && !invalid && !noEdit) {
    if (draft.crop) editPlan.push(`Crop ${draft.crop.width} × ${draft.crop.height}`);
    if (draft.rotation) editPlan.push(`Rotate ${draft.rotation}°`);
    if (draft.resizeWidth) editPlan.push(`Resize to ${draft.resizeWidth} px`);
    if ((draft.start ?? 0) > 0 || draft.end !== undefined) editPlan.push(`${draft.start ?? 0}–${draft.end ?? file.duration} s`);
    if (draft.firstPage !== undefined || draft.lastPage !== undefined) editPlan.push(`Pages ${draft.firstPage ?? 1}–${draft.lastPage ?? file.pages}`);
  }
  const optionsId = `conversion-options-${file.id}`;
  const hasOptions = isConvert && !why && !!draft && hasConversionOptions(file, draft);
  const applicable = isConvert && draft && !why ? work.applicableFor(item, draft) : [];
  const canExpand = hasOptions || applicable.length > 0;
  const expanded = canExpand && expandedId === file.id;
  const defaultDraft = isConvert && draft ? settingsFor({ file }, mode) : undefined;
  const customizedOptions = draft && defaultDraft && (
    draft.quality !== withFormat(defaultDraft, draft.format, mode).quality
      || (draft.firstPage ?? 1) !== 1 || (draft.lastPage ?? file.pages) !== file.pages
  );
  const showPageCount = isConvert && file.category === 'pdf' && draft?.format === 'png';
  const optionSummary = !expanded && !why && !invalid && draft && (customizedOptions || showPageCount) ? conversionOptionsSummary(file, draft) : undefined;
  const summary = (isConvert ? [why ? 'Unavailable' : item.excluded ? 'Excluded' : invalid ? 'Check settings' : undefined, optionSummary, metadata(file)]
    : [`${source} ${destination && !why && !item.excluded && !invalid && !noEdit ? '→' : '·'} ${plan}`, ...editPlan, formatBytes(file.bytes)])
    .filter(Boolean).join(' · ');
  const note = isConvert && !why ? file.note : undefined;
  const details = [why, error, note].filter(Boolean).join(' ');
  let savedLabel = result?.state === 'done' && result.outputs.length > 1 ? `${result.outputs.length} outputs` : 'Saved';
  if (mode === 'compress' && output) {
    const percent = file.bytes > 0 ? Math.round(Math.abs(1 - output.bytes / file.bytes) * 100) : 0;
    savedLabel = percent ? `${percent}% ${output.bytes < file.bytes ? 'smaller' : 'larger'}` : 'Similar size';
  }

  return <li className="px-2 py-1">
    <div className="flex min-w-0 items-center gap-1">
      <Checkbox label={`Include ${file.name}`} hideLabel checked={included} disabled={busy || !!why}
        className="min-h-9 min-w-7 justify-center" onCheckedChange={() => work.toggleIncluded(file.id)} />
      <ListRow as={selectable ? 'button' : 'div'} selected={selectable ? work.active?.file.id === file.id : expanded} actions="always" className={cn("min-h-12 flex-1", isConvert && "convert-row")}
        aria-label={selectable ? `Settings for ${file.name}` : undefined}
        aria-describedby={`plan-${file.id}${details ? ' detail-' + file.id : ''}`}
        onClick={selectable ? select : undefined}
        surfaceRef={(element) => { rowSurface.current = element; register(element); }}
        surfaceProps={selectable ? { 'aria-current': undefined, 'aria-pressed': work.active?.file.id === file.id } : { 'aria-current': undefined, tabIndex: -1 }}>
        <ListRow.Leading className="file-type-icon"><Icon size={19} aria-hidden="true" /></ListRow.Leading>
        <ListRow.Content>
          <Label.sm tone="primary" className="truncate" title={file.name}>{file.name}</Label.sm>
          <Label.xs tone="secondary" className="wrap-anywhere" id={`plan-${file.id}`} title={metadata(file)}>
            {summary}
          </Label.xs>
        </ListRow.Content>
        <ListRow.Actions>
          {isConvert && !why && draft && <div className="flex shrink-0 items-center gap-1">
            <ArrowRight size={14} aria-hidden="true" className="text-tertiary" />
            <div className="w-24">
              <FormatSelect settings={draft} choices={choicesFor(file, mode)} disabled={busy} label={`Output format for ${file.name}`} hideLabel
                change={(format) => {
                  const next = withFormat(draft, format, mode);
                  if (expanded && !hasConversionOptions(file, next) && !work.applicableFor(item, next).length) onExpand(undefined);
                  work.changeSettings(next, file.id);
                }} />
            </div>
          </div>}
          {canExpand && <Button ref={optionsButton} variant="ghost" size="sm" disabled={busy} label={`Options for ${file.name}`}
            aria-expanded={expanded} aria-controls={expanded ? optionsId : undefined} onClick={() => onExpand(expanded ? undefined : file.id)}>
            Options <CaretDown size={13} aria-hidden="true" className={cn('text-tertiary', expanded && 'rotate-180')} />
          </Button>}
          {result?.state === 'working' && <Spinner size="sm" label="Processing" />}
          {output && <Tooltip content={`Show ${output.name} · ${formatBytes(output.bytes)}`}>
            <Button variant="ghost" size="sm" className="text-success" label={`${savedLabel}, show ${output.name}`}
              onClick={() => work.reveal(output.id)}><CheckCircle size={15} aria-hidden="true" />
              <span className={cn(mode !== 'compress' && 'max-[710px]:hidden')}>{savedLabel}</span><ArrowSquareOut size={12} aria-hidden="true" />
            </Button>
          </Tooltip>}
          <Tooltip content="Remove file" disabled={busy}>
            <Button.Icon variant="ghost" size="sm" disabled={busy} label={`Remove ${file.name}`} onClick={remove}><X aria-hidden="true" /></Button.Icon>
          </Tooltip>
        </ListRow.Actions>
      </ListRow>
    </div>
    {details && <div className="flex flex-wrap items-center gap-2 ps-8 pe-2 pb-1">
      <Paragraph.xs id={`detail-${file.id}`} tone={error ? 'error' : 'secondary'} className="flex min-w-0 items-start gap-1 wrap-anywhere">
        {!error && (why ? <MinusCircle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
          : <WarningCircle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />)}{details}
      </Paragraph.xs>
      {isConvert && why && <Button variant="outline" size="sm" disabled={busy} onClick={() => work.changeMode('archive')}>
        Switch to Archive
      </Button>}
    </div>}
    {expanded && draft && <div id={optionsId} role="region" aria-label={`Conversion options for ${file.name}`} data-file-options={file.id}
      className="mt-1 flex flex-col gap-3 border-t border-secondary py-3 ps-8 pe-2">
      {hasOptions && <OutputSettings mode="convert" item={item} settings={draft} busy={busy} change={(next) => work.changeSettings(next, file.id)} />}
      {applicable.length > 0 && <Button variant="outline" size="sm" className="w-fit max-w-full whitespace-normal" disabled={busy}
        onClick={() => {
          if (hasOptions) optionsButton.current?.focus();
          else {
            rowSurface.current?.focus();
            onExpand(undefined);
          }
          work.applyFrom(item);
        }}>
        Apply {hasQuality(file, draft.format) ? 'format and quality' : 'format'} to {applicable.length} other {applicable.length === 1 ? 'file' : 'files'}
      </Button>}
    </div>}
  </li>;
}

export function FileQueue({ work, select, remove, register, expandedId, onExpand, disclosure }: {
  work: Workbench; select: (id: string) => void; remove: (ids: string[]) => void;
  register: (id: string, element: HTMLElement | null) => void;
  expandedId?: string; onExpand: (id: string | undefined) => void;
  disclosure?: { open: boolean; onChange: (open: boolean) => void };
}) {
  const entries: MenuEntry[] = [];
  if (work.eligible.length > 1) {
    entries.push(
      { id: 'include', label: 'Include all eligible files', disabled: work.included.length === work.eligible.length, onSelect: () => work.setAllIncluded(true) },
      { id: 'exclude', label: 'Exclude all eligible files', disabled: !work.included.length, onSelect: () => work.setAllIncluded(false) },
      { separator: true },
    );
  }
  entries.push({ id: 'clear', label: work.workspace === 'all' ? 'Clear queue' : `Clear ${workspaceLabels[work.workspace].toLowerCase()}`,
    danger: true, onSelect: () => remove(work.items.map(({ file }) => file.id)) });
  const menu = work.items.length > 1 && <DropdownMenu align="end" label="File actions" disabled={work.busy} entries={entries}
    trigger={<Button variant="ghost" size="sm"><DotsThree size={16} aria-hidden="true" />File actions</Button>} />;
  const list = <ScrollArea aria-label="Files in this workspace" className="queue-list" viewportClassName="queue-list vertical-file-viewport">
    <ul className="list-none divide-y divide-secondary" aria-label="Queued files">
      {work.items.map((item) => <FileRow key={item.file.id} item={item} work={work} select={() => select(item.file.id)}
        remove={() => remove([item.file.id])} register={(element) => register(item.file.id, element)} expandedId={expandedId} onExpand={onExpand} />)}
    </ul>
  </ScrollArea>;

  return <Panel fill={false} variant="bordered" aria-label="Files" className="queue-panel rounded-container">
    {disclosure ? <Accordion value={disclosure.open ? ['files'] : []} onValueChange={(value) => disclosure.onChange(value.includes('files'))} multiple={false}>
      <Accordion.Item value="files">
        <Accordion.Header>
          Files in this workspace
          <Label.xs tone="secondary" aria-hidden="true">{work.items.length} {work.items.length === 1 ? 'file' : 'files'} · {work.included.length} included</Label.xs>
          {menu && <Accordion.Actions>{menu}</Accordion.Actions>}
        </Accordion.Header>
        <Accordion.Panel className="border-t border-secondary px-0 pb-0">{disclosure.open ? list : null}</Accordion.Panel>
      </Accordion.Item>
    </Accordion> : <>
      <Panel.Header><Panel.HeaderContent>Files</Panel.HeaderContent>{menu && <Panel.HeaderActions>{menu}</Panel.HeaderActions>}</Panel.Header>
      {list}
    </>}
  </Panel>;
}
