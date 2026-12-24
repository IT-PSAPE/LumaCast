import { formatBytes } from '@lumacast/media-model';
import { Button, Checkbox, Plus } from '@lumacast/ui';
import type { ArchiveChoices, Choices, DataChoices, FileEdit, FileInfo, PdfChoices } from '../shared/api';
import { archiveFormats, dataFormats, pdfFormats, type ArchiveFormat, type PdfFormat } from '../shared/kinds';
import { Bar, BarNote, Divider, Space } from './Bar';
import { countOf, exportLabel } from './messages';
import { Picker } from './Picker';
import { createLabel } from './status';
import { useWideBar } from './use-media';

interface CommonProps { disabled: boolean; canExport: boolean; onChoose: (change: Partial<Choices>) => void; onExport: () => void }
interface FileBarProps extends CommonProps {
  file: FileInfo;
  edit: FileEdit;
  /** How many results Export makes. */
  exporting: number;
  /** Why Export is off, when it needs saying. */
  reason: string | null;
  onEdit: (change: Partial<FileEdit>) => void;
}

const pdfNames: Record<PdfFormat, string> = { pdf: 'PDF', png: 'PNG', txt: 'Text' };
const pdfRows: Record<PdfFormat, string> = { pdf: 'PDF', png: 'PNG, one per page', txt: 'Text' };
const pdfSizes = [['original', 'Original'], ['smaller', 'Smaller'], ['smallest', 'Smallest']] as const;

function Reason({ reason }: { reason: string }) {
  const wide = useWideBar();
  if (!wide) return <BarNote>{reason}</BarNote>;
  return <p role="status" title={reason} className="line-clamp-2 min-w-0 text-body-md leading-tight break-words text-error">{reason}</p>;
}

function kept(total: number | undefined, out: readonly number[] | undefined, one: string, several: string): string {
  if (!total) return `No ${several}`;
  return `${total - (out?.length ?? 0)} of ${total} ${total === 1 ? one : several} kept`;
}

export function PdfBar({ file, edit, choices, ghostscript, bytes, exporting, reason, disabled, canExport, onEdit, onChoose, onInstall, onExport }: FileBarProps & {
  choices: PdfChoices; ghostscript: boolean; bytes: number | null; onInstall: () => void;
}) {
  const wide = useWideBar();
  const size = pdfSizes.find(([id]) => id === choices.size)![1];
  return <Bar label="Convert">
    <Count disabled={disabled}>{kept(disabled ? 0 : file.pages, edit.pagesOut, 'page', 'pages')}</Count>
    <Button className="shrink-0" disabled={disabled || !edit.pagesOut?.length} onClick={() => onEdit({ pagesOut: undefined })}>Keep All</Button>
    <Divider />
    <Picker label="Format" value={pdfNames[choices.format]} disabled={disabled} className="w-21">
      {pdfFormats.map((format) => <Picker.Item key={format} id={format} label={pdfRows[format]} checked={format === choices.format} onSelect={() => onChoose({ format })} />)}
    </Picker>
    <Picker label="Size" value={size} disabled={disabled || choices.format !== 'pdf'} className={wide ? 'w-28' : 'w-26'} menuClassName="w-58">
      {pdfSizes.map(([id, name]) => <Picker.Item key={id} id={id} label={name} checked={id === choices.size}
        disabled={id !== 'original' && !ghostscript} onSelect={() => onChoose({ size: id })} />)}
      {ghostscript ? null : <>
        <Picker.Separator />
        <div className="select-none px-2 py-1.5 text-body-sm text-secondary">Needs Ghostscript</div>
        <Picker.Item label="How to Install" onSelect={onInstall} />
      </>}
    </Picker>
    {reason ? <Reason reason={reason} /> : !disabled && bytes !== null && choices.format === 'pdf'
      ? <span className="min-w-0 truncate text-label-md tabular-nums">About {formatBytes(bytes)}</span> : null}
    <Space />
    <Button variant="primary" className="shrink-0" disabled={disabled || !canExport} onClick={onExport}>{exportLabel(choices.format === 'png' ? 'picture' : 'pdf', exporting, !wide)}</Button>
  </Bar>;
}

export function DataBar({ file, edit, choices, exporting, reason, disabled, canExport, onEdit, onChoose, onExport }: FileBarProps & { choices: DataChoices }) {
  const wide = useWideBar();
  return <Bar label="Convert">
    <Count disabled={disabled}>{kept(disabled ? 0 : file.columns, edit.columnsOut, 'column', 'columns')}</Count>
    <Button className="shrink-0" disabled={disabled || !edit.columnsOut?.length} onClick={() => onEdit({ columnsOut: undefined })}>Keep All</Button>
    {/* A record in JSON always names its values. */}
    <Checkbox className="shrink-0" label={wide ? 'First row is column names' : 'First row is names'} checked={edit.headerRow !== false}
      disabled={disabled || file.extension === 'json'} onCheckedChange={(headerRow) => onEdit({ headerRow })} />
    <Divider />
    <Picker label="Format" value={choices.format.toUpperCase()} disabled={disabled} className="w-21">
      {dataFormats.map((format) => <Picker.Item key={format} id={format} label={format.toUpperCase()} checked={format === choices.format} onSelect={() => onChoose({ format })} />)}
    </Picker>
    {reason ? <Reason reason={reason} /> : null}
    <Space />
    <Button variant="primary" className="shrink-0" disabled={disabled || !canExport} onClick={onExport}>{exportLabel('data', exporting, !wide)}</Button>
  </Bar>;
}

function Count({ disabled, children }: { disabled: boolean; children: string }) {
  return <span className={`min-w-38 shrink-0 text-label-md tabular-nums ${disabled ? 'opacity-50' : ''}`}>{children}</span>;
}

const archiveNames: Record<ArchiveFormat, [short: string, row: string]> = { zip: ['ZIP', 'ZIP, one file'], gz: ['GZIP', 'GZIP, one per file'] };

export function ArchiveBar({ count, bytes, choices, disabled, reading, canExport, onAdd, onChoose, onExport }: CommonProps & {
  count: number; bytes: number; choices: ArchiveChoices; reading: boolean; onAdd: () => void;
}) {
  return <Bar label="Archive">
    <Button className="shrink-0" disabled={disabled || reading} onClick={onAdd}><Plus aria-hidden="true" className="size-icon-sm" />Add Files</Button>
    <span className="shrink-0 text-label-md tabular-nums">{countOf('archive', count)}, {formatBytes(bytes)}</span>
    <Divider />
    <Picker label="Format" value={archiveNames[choices.format][0]} disabled={disabled} className="w-21" menuClassName="w-46">
      {archiveFormats.map((format) => <Picker.Item key={format} id={format} label={archiveNames[format][1]} checked={format === choices.format} onSelect={() => onChoose({ format })} />)}
    </Picker>
    <Space />
    <Button variant="primary" className="shrink-0" disabled={disabled || !canExport} onClick={onExport}>{createLabel(choices.format, count)}</Button>
  </Bar>;
}
