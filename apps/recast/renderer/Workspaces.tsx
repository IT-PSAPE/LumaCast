import { CaretDown, Files } from '@phosphor-icons/react';
import { Button, DropdownMenu, Field, Label, ListRow, SegmentedControl, Select, Sidebar } from '@lumacast/ui';
import type { Mode } from '../shared/formats';
import { categoryIcons, modes } from './icons';
import type { Workspace } from './model';
import type { Workbench } from './FileQueue';

export const workspaceLabels = {
  all: 'All files', image: 'Images', video: 'Video', audio: 'Audio', pdf: 'PDFs', data: 'Data', archive: 'Other files',
} satisfies Record<Workspace, string>;
const spaces = Object.keys(workspaceLabels) as Workspace[];

export const workspaceDescriptions = {
  all: 'Convert, compress, edit, or archive files.',
  image: 'Convert, compress, crop, resize, or rotate images.',
  video: 'Convert and compress videos, trim clips, or extract audio.',
  audio: 'Convert, compress, or trim audio.',
  pdf: 'Extract pages or text, save pages as images, or compress a PDF.',
  data: 'Convert tables between CSV, TSV, and JSON, or create an archive.',
  archive: 'Bundle files into a ZIP, or create a GZIP for each file.',
} satisfies Record<Workspace, string>;

const sourceNames = {
  image: 'images', video: 'video files', audio: 'audio files', pdf: 'PDFs', data: 'data files', archive: 'files',
};

const editTasks = {
  image: { label: 'Crop & resize', title: 'Edit images', description: 'Crop, resize, or rotate an image and preview the result.' },
  video: { label: 'Trim', title: 'Trim video', description: 'Choose a start and end point, then preview the clip.' },
  audio: { label: 'Trim', title: 'Trim audio', description: 'Listen to a selection and save it as a new audio file.' },
  pdf: { label: 'Extract pages', title: 'Extract PDF pages', description: 'Preview a document and choose the pages to keep.' },
};

const conversionDescriptions = {
  image: 'Choose the output format and quality for each image.',
  video: 'Change the video format or extract an audio track.',
  audio: 'Change audio formats, including MP3, WAV, FLAC, and Opus.',
  pdf: 'Save pages as images or extract selectable text.',
  data: 'Convert tables between CSV, TSV, and JSON.',
  archive: '',
};

export function workspaceTask(space: Workspace, mode: Mode) {
  if (space === 'all') return modes[mode];
  if (mode === 'edit' && space in editTasks) return editTasks[space as keyof typeof editTasks];
  const names = sourceNames[space];
  if (mode === 'archive') return { label: 'Archive', title: space === 'archive' ? 'Archive files' : `Archive ${names}`,
    description: 'Create one ZIP for the included files or a separate GZIP for each.' };
  return { label: modes[mode].label, title: `${modes[mode].label} ${names}`,
    description: mode === 'convert' ? conversionDescriptions[space] : `Choose the compression settings for your ${names}.` };
}

type NavProps = { work: Workbench; change: (next: Workspace) => void };

export function WorkspaceSidebar({ work, change }: NavProps) {
  return <Sidebar width={174} className="workspace-sidebar py-2">
    <Sidebar.Nav aria-label="File workspaces">
      <Sidebar.Group label="Workspaces">
        {spaces.map((value) => {
          const Icon = value === 'all' ? Files : categoryIcons[value];
          const label = workspaceLabels[value];
          return <ListRow key={value} as="button" selected={work.workspace === value} disabled={work.busy}
            aria-label={label} onClick={() => change(value)} surfaceProps={{ 'aria-current': work.workspace === value ? 'page' : undefined }}>
            <ListRow.Leading><Icon size={17} aria-hidden="true" /></ListRow.Leading>
            <ListRow.Content><Label.sm>{label}</Label.sm></ListRow.Content>
            {work.workspaceCounts[value] > 0 && <ListRow.Trailing><Label.xs tone="muted" className="pe-2 tabular-nums">
              {work.workspaceCounts[value]}
            </Label.xs></ListRow.Trailing>}
          </ListRow>;
        })}
      </Sidebar.Group>
    </Sidebar.Nav>
  </Sidebar>;
}

export function CompactWorkspace({ work, change }: NavProps) {
  return <div className="compact-workspace shrink-0">
    <Field labelPlacement="inline" disabled={work.busy}>
      <Field.Label>Workspace</Field.Label>
      <Select<Workspace> value={work.workspace} onValueChange={change}>
        {spaces.map((value) => <Select.Option key={value} value={value}>
          {work.workspaceCounts[value] ? `${workspaceLabels[value]} (${work.workspaceCounts[value]})` : workspaceLabels[value]}
        </Select.Option>)}
      </Select>
    </Field>
  </div>;
}

export function ToolPicker({ work, compact = false, chosen = false, change }: {
  work: Workbench; compact?: boolean; chosen?: boolean; change: (mode: Mode) => void;
}) {
  const { workspace, workspaceModes, mode, busy } = work;
  if (workspaceModes.length < 2) return null;
  if (compact) {
    return <DropdownMenu align="end" label="File tools"
      trigger={<Button variant="ghost" size="sm" label={chosen ? `${workspaceTask(workspace, mode).label}, choose tool` : 'Choose tool'}>
        {chosen ? workspaceTask(workspace, mode).label : 'Choose tool'}<CaretDown size={12} aria-hidden="true" />
      </Button>}
      entries={workspaceModes.map((value) => {
        const Icon = modes[value].icon;
        return { id: value, label: workspaceTask(workspace, value).label, icon: <Icon />, onSelect: () => change(value) };
      })} />;
  }
  return <>
    <div className="narrow-tool-picker">
      <Field disabled={busy}>
        <Field.Label>Tool</Field.Label>
        <Select<Mode> value={mode} onValueChange={change}>
          {workspaceModes.map((value) => <Select.Option key={value} value={value}>{workspaceTask(workspace, value).label}</Select.Option>)}
        </Select>
      </Field>
    </div>
    <SegmentedControl label="File tools" value={mode} onValueChange={(next) => change(next as Mode)} className="mode-switch w-fit max-w-full">
    {workspaceModes.map((value) => {
      const Icon = modes[value].icon;
      return <SegmentedControl.Label className="min-h-8 gap-2 px-3" key={value} value={value} disabled={busy}>
        <Icon size={16} aria-hidden="true" />{workspaceTask(workspace, value).label}
      </SegmentedControl.Label>;
    })}
  </SegmentedControl>
  </>;
}
