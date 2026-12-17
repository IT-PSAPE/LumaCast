import type { ReactNode, RefObject } from 'react';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { Button, Label, Panel, Paragraph, Tooltip } from '@lumacast/ui';
import type { Workbench } from './FileQueue';
import { metadata, unavailable } from './model';
import { OutputSettings, SourcePreview } from './OutputSettings';

export function TaskWorkspace({ work, queue, inspector }: {
  work: Workbench; queue: ReactNode; inspector: RefObject<HTMLDivElement | null>;
}) {
  const { active, mode, settings, busy } = work;
  if (mode === 'convert') return queue;
  if (mode === 'archive') return <>
    <OutputSettings mode="archive" settings={work.archive} busy={busy} change={work.changeSettings} />
    {queue}
  </>;
  if (!active) return null;
  const why = unavailable(active.file, mode, work.configuration.tools);
  const editing = mode === 'edit' && settings && !why;
  const index = work.eligible.findIndex((item) => item.file.id === active.file.id);
  const title = editing ? 'Edit settings' : mode === 'compress' ? 'Compression settings' : 'File settings';

  return <>
    {editing && queue}
    <div className="workbench-panes">
      {editing ? <Panel fill={false} variant="bordered" className="rounded-container">
        <Panel.Header>
          <Panel.HeaderContent className="truncate" title={active.file.name}>{active.file.name}</Panel.HeaderContent>
          {work.eligible.length > 1 && <Panel.HeaderActions>
            <Tooltip content="Previous file"><Button.Icon variant="ghost" size="sm" disabled={index <= 0}
              label="Previous editable file" onClick={() => work.select(work.eligible[index - 1].file.id)}><CaretLeft /></Button.Icon></Tooltip>
            <Label.xs tone="secondary">{index + 1} / {work.eligible.length}</Label.xs>
            <Tooltip content="Next file"><Button.Icon variant="ghost" size="sm" disabled={index >= work.eligible.length - 1}
              label="Next editable file" onClick={() => work.select(work.eligible[index + 1].file.id)}><CaretRight /></Button.Icon></Tooltip>
          </Panel.HeaderActions>}
        </Panel.Header>
        <Panel.Body padded><SourcePreview file={active.file} settings={settings} mode={mode} onSettings={work.changeSettings} disabled={busy} /></Panel.Body>
      </Panel> : queue}
      <div ref={inspector} tabIndex={-1} className="min-w-0 rounded-container outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        role="region" aria-label={`File settings for ${active.file.name}`}>
        <Panel fill={false} variant="bordered" className="rounded-container">
          <Panel.Header><Panel.HeaderContent>{title}</Panel.HeaderContent></Panel.Header>
          {!editing && <div className="flex min-w-0 flex-col gap-0.5 px-3 pt-3">
            <Label.sm weight="strong" className="wrap-anywhere">{active.file.name}</Label.sm>
            <Paragraph.xs tone="secondary">{metadata(active.file)}{active.excluded ? ' · Excluded' : ''}</Paragraph.xs>
          </div>}
          {editing && active.excluded && <Paragraph.xs tone="secondary" className="px-3 pt-3">Excluded from export</Paragraph.xs>}
          <Panel.Body padded><OutputSettings key={`${active.file.id}-${mode}`} mode={mode} item={active} settings={settings}
            unavailable={why} busy={busy} change={work.changeSettings} /></Panel.Body>
          {why && <Panel.Footer><Button variant="outline" size="sm" disabled={busy}
            onClick={() => work.changeMode('archive')}>Switch to Archive</Button></Panel.Footer>}
          {work.applicable.length > 0 && <Panel.Footer className="py-2">
            <Button variant="ghost" size="sm" disabled={busy} className="h-auto whitespace-normal text-left"
              onClick={() => work.applyToOthers()}>Apply format and quality to {work.applicable.length} other {work.applicable.length === 1 ? 'file' : 'files'}</Button>
          </Panel.Footer>}
        </Panel>
      </div>
    </div>
  </>;
}
