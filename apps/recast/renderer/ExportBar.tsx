import { CheckCircle, DownloadSimple, FolderOpen } from '@phosphor-icons/react';
import { Banner, Button, Label, Paragraph, Progress, Spinner } from '@lumacast/ui';
import { needsEdit } from './model';
import type { Workbench } from './FileQueue';

function count(value: number, singular: string) {
  return `${value} ${singular}${value === 1 ? '' : 's'}`;
}

function actionLabel(work: Workbench) {
  const n = work.targets.length;
  const zip = work.mode === 'archive' && work.archive.format === 'zip';
  if (work.repeat) return zip ? 'Create another ZIP' : `Export ${count(n, 'file')} again`;
  if (n && work.targets.every((item) => work.resultFor(item)?.state === 'error')) return `Retry ${count(n, 'file')}`;
  if (zip) return 'Create ZIP';
  if (work.mode === 'edit') return n ? `Save ${count(n, 'edit')}` : 'Save edits';
  const verb = work.mode === 'convert' ? 'Convert' : work.mode === 'compress' ? 'Compress' : 'Create';
  if (work.mode === 'archive') return n ? `Create ${count(n, 'GZIP')}` : 'Create GZIP';
  return n ? `${verb} ${count(n, 'file')}` : `${verb} files`;
}

export function Notice({ work, hideResultAction = false }: { work: Workbench; hideResultAction?: boolean }) {
  const { notice } = work;
  if (!notice) return null;
  const id = hideResultAction ? undefined : notice.outputId;
  return <Banner tone={notice.tone} size="sm" className="export-notice">
    <Banner.Icon /><Banner.Content><Banner.Description>{notice.text}</Banner.Description></Banner.Content>
    {(id || notice.viewAll) && <Banner.Actions>{notice.viewAll && <Button variant="ghost" size="sm" onClick={() => work.changeWorkspace('all')}>View all files</Button>}{id && <Button variant="ghost" size="sm" onClick={() => work.reveal(id)}>Show in folder</Button>}</Banner.Actions>}
    <Banner.Dismiss label="Dismiss message" onClick={work.dismissNotice} />
  </Banner>;
}

function scopeDescription(work: Workbench) {
  if (!work.eligible.length) return 'Choose Archive to include these files.';
  if (!work.included.length) return 'Include a file to continue.';
  if (work.invalid) return '';
  if (work.mode === 'edit') {
    if (!work.targets.length) return 'Make an edit to save a copy.';
    const unchanged = work.included.filter(needsEdit).length;
    const ready = `${count(work.targets.length, 'edit')} ${work.repeat ? 'saved' : 'ready'}`;
    return unchanged ? `${ready} · ${unchanged} unchanged` : ready;
  }
  if (work.mode === 'archive' && work.archive.format === 'zip') return `${count(work.included.length, 'file')} in one ZIP`;
  return `${work.included.length} of ${count(work.items.length, 'file')} included`;
}

export function ExportBar({ work, reviewInvalid }: { work: Workbench; reviewInvalid: () => void }) {
  const { configuration, progress, invalid } = work;
  const path = configuration.outputFolder;
  const folder = (/^[a-z]:[/\\]$/i.test(path) ? path : path.split(/[/\\]/).filter(Boolean).at(-1)) || path;
  const previousResult = work.repeat && work.resultFor(work.targets[0]);
  const savedOutput = previousResult && previousResult.state === 'done' ? previousResult.outputs[0] : undefined;
  const completedNotice = savedOutput && work.notice?.tone === 'success' && work.notice.outputId && !work.notice.viewAll
    ? work.notice : undefined;
  return <footer aria-label="Export" className="shrink-0 border-t border-secondary bg-primary">
    <div className="workbench-width flex flex-col gap-2 py-3">
      {!completedNotice && <Notice work={work} hideResultAction={!!savedOutput} />}
      {invalid && <div className="flex items-center justify-end gap-2" role="status">
        <Paragraph.xs tone="error" className="truncate">Check the settings for {invalid.file.name}.</Paragraph.xs>
        <Button variant="outline" size="sm" onClick={reviewInvalid}>Review settings</Button>
      </div>}
      {progress ? <div className="flex min-w-0 items-center gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-2" role="status">
          <Label.sm className="truncate" title={progress.name}>{progress.stopping ? 'Stopping' : 'Exporting'} {progress.current} of {progress.total} · {progress.name}</Label.sm>
          <Progress size="sm" label="Completed exports" max={progress.total} value={progress.total === 1 ? null : progress.current - 1} />
        </div>
        <Button variant="outline" size="lg" disabled={progress.stopping} onClick={() => void work.cancel()}>
          {progress.stopping && <Spinner size="xs" />}{progress.stopping ? 'Stopping…' : 'Cancel export'}
        </Button>
      </div> : <div className="export-actions">
        <div className="flex min-w-0 items-center gap-2">
          <Label.xs tone="secondary" className="shrink-0">Save to</Label.xs>
          <Button variant="outline" size="lg" disabled={!path} className="min-w-0" title={path} onClick={() => void work.chooseFolder()}
            label={`Choose output folder, current folder ${folder}`}>
            <FolderOpen size={16} aria-hidden="true" /><span className="truncate">{folder || 'Choose folder'}</span>
          </Button>
        </div>
        {completedNotice ? <Paragraph.xs role="status" tone="secondary" className="scope-summary flex min-w-0 items-center gap-1.5">
          <CheckCircle size={15} className="shrink-0 text-success" aria-hidden="true" />{completedNotice.text}
        </Paragraph.xs> : <Paragraph.xs tone="secondary" className="scope-summary">{scopeDescription(work)}</Paragraph.xs>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant={savedOutput ? 'ghost' : 'primary'} size={savedOutput ? 'sm' : 'xl'} disabled={!!invalid || !work.targets.length || !path}
            onClick={() => void work.run()}>{!savedOutput && <DownloadSimple size={16} aria-hidden="true" />}{actionLabel(work)}</Button>
          {savedOutput && <Button variant="primary" size="xl" onClick={() => void work.reveal(completedNotice?.outputId ?? savedOutput.id)}>
            <FolderOpen size={16} aria-hidden="true" />Show in folder
          </Button>}
        </div>
      </div>}
    </div>
  </footer>;
}
