import { Button, Modal } from '@lumacast/ui';
import { FileCsv, FilePdf, FileArchive, FilmStrip, ImageSquare, MusicNotes, type Icon } from '@phosphor-icons/react';
import type { Tools } from '../shared/api';

interface Row { icon: Icon; kind: string; opens: string; saves: string; needs?: (tools: Tools) => string | null }

const needsFfmpeg = (tools: Tools) => tools.ffmpeg ? null : 'Needs FFmpeg';
const rows: Row[] = [
  { icon: ImageSquare, kind: 'Pictures', opens: 'JPG, PNG, WebP, AVIF, TIFF, GIF, SVG', saves: 'JPEG, PNG, WebP, AVIF, TIFF' },
  { icon: FilmStrip, kind: 'Video', opens: 'MP4, MOV, M4V, WebM, MKV, AVI, MPEG, TS, MTS, M2TS, FLV, WMV, 3GP, MXF, OGV', saves: 'MP4, MOV, WebM, MKV, or sound only', needs: needsFfmpeg },
  { icon: MusicNotes, kind: 'Sound', opens: 'MP3, WAV, M4A, FLAC, AAC, OGG, Opus, AIFF, ALAC, WMA, APE, CAF, AC3, AMR, WV, TTA', saves: 'MP3, M4A, WAV, FLAC, OGG, Opus, AIFF', needs: needsFfmpeg },
  { icon: FilePdf, kind: 'PDF', opens: 'PDF', saves: 'PDF, PNG, Text', needs: (tools) => tools.ghostscript ? null : 'Some choices need Ghostscript' },
  { icon: FileCsv, kind: 'Data', opens: 'CSV, TSV, JSON', saves: 'CSV, TSV, JSON' },
  { icon: FileArchive, kind: 'Any file', opens: 'Everything else', saves: 'ZIP, GZIP' },
];

export function FormatsDialog({ open, tools, checking, stillMissing, onClose, onInstall, onCheck }: {
  open: boolean; tools: Tools; checking: boolean; /** A check found nothing new. */ stillMissing: boolean; onClose: () => void; onInstall: (tool: 'ffmpeg' | 'ghostscript') => void; onCheck: () => void;
}) {
  const missing = [tools.ffmpeg ? '' : 'FFmpeg', tools.ghostscript ? '' : 'Ghostscript'].filter(Boolean);
  return <Modal open={open} onClose={onClose} className="w-[min(45.5rem,95vw)]">
    <Modal.Header><Modal.Title>Supported Formats</Modal.Title></Modal.Header>
    <Modal.Body className="overflow-y-auto px-4 pt-2 pb-3">
      <table className="w-full border-separate border-spacing-0 text-left text-body-md">
        <thead className="text-body-sm text-tertiary"><tr>
          <th scope="col" className="w-39 pt-2 pb-1 pr-4 font-normal">Kind</th>
          <th scope="col" className="pt-2 pb-1 pr-6 font-normal">Opens</th>
          <th scope="col" className="w-65 pt-2 pb-1 font-normal">Saves as</th>
        </tr></thead>
        <tbody>{rows.map(({ icon: Glyph, kind, opens, saves, needs }) => {
          const missing = needs?.(tools);
          return <tr key={kind} className="align-top">
            <th scope="row" className="py-3 pr-4 text-label-md"><span className="flex items-center gap-2"><Glyph aria-hidden="true" className="size-icon-md text-tertiary" />{kind}</span></th>
            <td className="py-3 pr-6">{opens}{missing ? <span className="mt-0.5 block text-warning">{missing}</span> : null}</td>
            <td className="py-3">{saves}</td>
          </tr>;
        })}</tbody>
      </table>
    </Modal.Body>
    {!missing.length ? null : <Modal.Footer>
      <p role="status" className="mr-auto min-w-0 truncate text-body-md text-secondary">{stillMissing ? `${missing.join(' and ')} ${missing.length > 1 ? 'were' : 'was'} not found.` : ''}</p>
      <Button onClick={() => onInstall(tools.ffmpeg ? 'ghostscript' : 'ffmpeg')}>How to Install</Button>
      <Button variant="primary" loading={checking} onClick={onCheck}>Check Again</Button>
    </Modal.Footer>}
  </Modal>;
}
