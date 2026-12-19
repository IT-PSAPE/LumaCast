import { Modal, Body, ScrollArea, Heading } from '@lumacast/ui';
import { categories, formats, outputFormats, toolFor, type Category, type Mode, type Tools } from '../shared/formats';
import { categoryIcons, modes } from './icons';

const categoryList = Object.keys(categories) as Category[];
const modeList = Object.keys(modes) as Mode[];

export function FormatsDialog({ open, close, tools }: { open: boolean; close: () => void; tools: Tools }) {
  return <Modal open={open} onClose={close} className="w-width-xl max-w-[95vw]">
    <Modal.Header><Modal.Title>Supported formats</Modal.Title></Modal.Header>
    <Modal.Body>
      <ScrollArea aria-label="Format availability" className="h-full max-h-[65vh]" viewportClassName="max-h-[65vh]">
        <div className="divide-y divide-secondary px-4">
          {categoryList.map((key) => {
            const Icon = categoryIcons[key];
            const { label, inputs } = categories[key];
            return <section className="flex items-start gap-3 py-3" key={key}>
              <span className="grid size-8 shrink-0 place-items-center rounded-control bg-secondary text-tertiary"><Icon size={18} aria-hidden="true" /></span>
              <div className="flex min-w-0 flex-col gap-1">
                <Heading.lg as="h3" className="text-label-md" tone="primary">{label}</Heading.lg>
                <Body.sm tone="secondary">{inputs.length ? inputs.map((extension) => extension.toUpperCase()).join(', ') : 'Any regular file'}</Body.sm>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-body-sm">
                  {modeList.filter((mode) => (key === 'archive' ? mode === 'archive' : mode !== 'archive') && outputFormats(key, mode).length > 0)
                    .map((mode) => {
                      const needed = toolFor(key, mode);
                      return <div key={mode} className="contents">
                        <dt className="font-medium text-primary">{modes[mode].label}</dt>
                        <dd className="text-secondary">{outputFormats(key, mode).map((format) => formats[format]).join(', ')}
                          {needed && !tools[needed] && <span className="text-warning"> · Requires {needed === 'media' ? 'FFmpeg and FFprobe' : 'Ghostscript'}</span>}
                        </dd>
                      </div>;
                    })}
                </dl>
              </div>
            </section>;
          })}
        </div>
      </ScrollArea>
    </Modal.Body>
  </Modal>;
}
