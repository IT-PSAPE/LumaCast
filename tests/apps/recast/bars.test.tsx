// @vitest-environment jsdom
import { TooltipProvider } from '@lumacast/ui';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileInfo, RecastApi } from '../../../apps/recast/shared/api';
import { noTools, firstChoices } from '../../../apps/recast/renderer/choices';
import { ConvertBar, type ConvertBarProps } from '../../../apps/recast/renderer/ConvertBar';
import { detailLine, FilesRow, rowWidth } from '../../../apps/recast/renderer/FilesRow';
import { parseRate, rateText } from '../../../apps/recast/renderer/MoreOptions';
import { ArchiveBar, DataBar, PdfBar } from '../../../apps/recast/renderer/OtherBars';
import { FormatsDialog } from '../../../apps/recast/renderer/FormatsDialog';
import { newItem } from '../../../apps/recast/renderer/store';
import { SizeField } from '../../../apps/recast/renderer/SizeField';

let root: Root;
let host: HTMLElement;
let wide = true;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  wide = true;
  window.matchMedia = ((query: string) => ({ matches: wide, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  Element.prototype.scrollIntoView ??= () => undefined;
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

const show = (node: ReactNode) => act(() => root.render(<TooltipProvider>{node}</TooltipProvider>));
const button = (name: string | RegExp) => [...host.querySelectorAll('button')].find((entry) => {
  const label = entry.getAttribute('aria-label') ?? entry.textContent ?? '';
  return typeof name === 'string' ? label === name : name.test(label);
}) as HTMLButtonElement;

const picture: FileInfo = { id: 'a', name: 'a.jpg', bytes: 18.4e6, extension: 'jpg', kind: 'picture', width: 6000, height: 4000, playable: false };
const none = () => undefined;
const convert: ConvertBarProps = {
  file: picture, choices: firstChoices.picture, tools: noTools, shape: 'original', gain: 0, count: 3, exporting: 3,
  sizes: { total: 9.8e6, quality: 75, smallest: null, videoRate: null, measuring: false, overBest: false }, disabled: false, unusable: false, canExport: true, reason: null, optionsOpen: false,
  onShape: none, onTurn: none, onMirror: none, onCropAll: none, onGain: none, onChoose: none, onOptions: none, onExport: none,
};

describe('the convert bar', () => {
  it('has words where there is room and a short label where there is not', () => {
    show(<ConvertBar {...convert} />);
    expect(button('Export 3 Pictures').disabled).toBe(false);
    expect(button('Crop All').disabled).toBe(false);
    wide = false;
    show(<ConvertBar key="short" {...convert} />);
    expect(button('Export 3')).toBeTruthy();
    expect(button('Crop All')).toBeUndefined();
    expect(button('More Options')).toBeTruthy();
  });
  it('keeps every tool in place and turns off what does not apply', () => {
    show(<ConvertBar {...convert} count={1} />);
    expect(button('Crop All').disabled).toBe(true);
    show(<ConvertBar {...convert} choices={{ ...firstChoices.video, format: 'mp3' }} />);
    expect([button('Rotate').disabled, button('Mirror').disabled, button(/^Format/).disabled]).toEqual([true, true, false]);
    show(<ConvertBar {...convert} choices={{ ...firstChoices.picture, format: 'png' }} />);
    expect(host.querySelector('input[aria-label="Total size"]')).toHaveProperty('disabled', true);
  });
  it('shows no size while no file can be used', () => {
    show(<ConvertBar {...convert} disabled />);
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Total size"]')!.value).toBe('');
    expect(button('Export 3 Pictures').disabled).toBe(true);
  });
});

describe('the row of files', () => {
  it('hides its scrollbar for certain, since the theme gives every element one', () => {
    const api = { thumbnail: async () => null } as unknown as RecastApi;
    show(<FilesRow api={api} items={[newItem(picture)]} selected="a" locked={false} canAdd onSelect={none} onStep={none} onRemove={none} onAdd={none} />);
    expect(host.querySelector('[aria-label="Open files"]')!.className).toContain('[scrollbar-width:none]!');
  });
  it('always shows a part of the next file when there are more', () => {
    for (let room = 200; room < 1000; room += 1) {
      const part = rowWidth(200, room) % 80;
      expect(rowWidth(200, room)).toBeLessThanOrEqual(room);
      expect(part).toBeGreaterThanOrEqual(16);
      expect(part).toBeLessThanOrEqual(56);
    }
    expect(rowWidth(3, 400)).toBe(400);
  });
});

describe('supported formats', () => {
  it('answers when a check finds nothing new', () => {
    const dialog = (missing: boolean) => <FormatsDialog open tools={noTools} checking={false} stillMissing={missing} onClose={none} onInstall={none} onCheck={none} />;
    show(dialog(false));
    expect(document.body.textContent).not.toContain('not found');
    show(dialog(true));
    expect(document.body.textContent).toContain('FFmpeg and Ghostscript were not found.');
  });
});

describe('why Export is off', () => {
  it('is said over the button, where the bar has no room for it', () => {
    show(<ConvertBar {...convert} canExport={false} reason="Set the end after the start in talk.mov" />);
    expect(host.querySelector('[role="toolbar"]')!.textContent).toContain('Set the end after the start in talk.mov');
  });
});

describe('the size field', () => {
  const field = () => host.querySelector('input')!;
  function type(text: string, key: string) {
    act(() => field().focus());
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), text);
      field().dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { field().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
  }
  it('takes a size on Enter and drops it on Escape', () => {
    const change = vi.fn();
    show(<SizeField bytes={1.9e9} measuring={false} several={false} smallest={null} disabled={false} onChange={change} />);
    type('500 MB', 'Escape');
    expect(change).not.toHaveBeenCalled();
    expect(field().value).toBe('1.9 GB');
    type('500 MB', 'Enter');
    expect(change).toHaveBeenCalledExactlyOnceWith(500e6);
  });
  it('leaves the size alone when a new estimate lands while the field is only visited', () => {
    const change = vi.fn();
    const at = (bytes: number) => show(<SizeField bytes={bytes} measuring={false} several={false} smallest={null} disabled={false} onChange={change} />);
    at(1.9e9);
    act(() => field().focus());
    at(2.4e9);
    act(() => field().blur());
    expect(change).not.toHaveBeenCalled();
    expect(field().value).toBe('2.4 GB');
  });
  it('dims a number that is out of date and keeps it in place', () => {
    show(<SizeField bytes={2e6} measuring several={false} smallest={null} disabled={false} onChange={none} />);
    expect(field().value).toBe('2 MB');
    expect(field().className).toContain('text-tertiary');
    expect(field().closest('[aria-busy="true"]')).toBeTruthy();
  });
  it('ignores words that are not a size', () => {
    const change = vi.fn();
    show(<SizeField bytes={1.9e9} measuring={false} several={false} smallest={null} disabled={false} onChange={change} />);
    type('small', 'Enter');
    expect(change).not.toHaveBeenCalled();
  });
  it('says a size is on its way until the first one lands', () => {
    show(<SizeField bytes={null} measuring several={false} smallest={null} disabled={false} onChange={none} />);
    expect(host.textContent).toBe('Measuring…');
  });
  it('says what the smallest size is', () => {
    show(<SizeField bytes={50e6} measuring={false} several={false} smallest={180e6} disabled={false} onChange={none} />);
    expect(host.textContent).toContain('Smallest is about 180 MB');
    expect(field().getAttribute('aria-invalid')).toBe('true');
  });
});

describe('the other bars', () => {
  const common = { disabled: false, canExport: true, exporting: 1, reason: null, onEdit: none, onChoose: none, onExport: none };
  it('counts pages and columns that are kept', () => {
    const pdf: FileInfo = { ...picture, kind: 'pdf', pages: 8 };
    show(<PdfBar {...common} file={pdf} edit={{ pagesOut: [3, 7] }} choices={firstChoices.pdf} ghostscript bytes={3.2e6} onInstall={none} />);
    expect(host.textContent).toContain('6 of 8 pages kept');
    expect(host.textContent).toContain('About 3.2 MB');
    expect(button('Keep All').disabled).toBe(false);
    show(<DataBar {...common} file={{ ...picture, kind: 'data', columns: 6 }} edit={{}} choices={firstChoices.data} />);
    expect(host.textContent).toContain('6 of 6 columns kept');
    expect(button('Keep All').disabled).toBe(true);
  });
  it('names the files of an archive', () => {
    show(<ArchiveBar {...common} count={4} bytes={1.2e9} choices={{ kind: 'archive', format: 'gz' }} reading={false} onAdd={none} />);
    expect(host.textContent).toContain('4 files, 1.2 GB');
    expect(button('Create 4 GZIP Files')).toBeTruthy();
  });
});

describe('small texts', () => {
  it('describes a file on one line', () => {
    expect(detailLine(picture, 1, 3, true)).toBe('1 of 3, 6000 × 4000, 18.4 MB');
    expect(detailLine(picture, 1, 1, false)).toBe('18.4 MB');
    expect(detailLine({ ...picture, problem: { code: 'moved' } }, 2, 3, true)).toBe('2 of 3');
    expect(detailLine({ ...picture, kind: 'video', duration: 3510, bytes: 3.2e9, hasAudio: false }, 2, 3, true)).toBe('2 of 3, 0:58:30, 3.2 GB, no sound');
    expect(detailLine({ ...picture, kind: 'video', duration: 3510, bytes: 3.2e9, hasAudio: true, soundLeftOut: 1 }, 2, 3, true)).toBe('2 of 3, 0:58:30, 3.2 GB, 1 sound track cannot be read');
    expect(detailLine({ ...picture, kind: 'sound', duration: 3510, bytes: 3.2e9, hasAudio: true, pictureLeftOut: true }, 2, 3, true)).toBe('2 of 3, 0:58:30, 3.2 GB, picture cannot be read');
  });
  it('says that only the first page or frame is used, and that an SVG is a drawing', () => {
    expect(detailLine({ ...picture, detail: 'first-page', pages: 4 }, 1, 1, true)).toBe('First of 4 pages, 6000 × 4000, 18.4 MB');
    expect(detailLine({ ...picture, detail: 'first-page' }, 1, 1, true)).toBe('First page only, 6000 × 4000, 18.4 MB');
    expect(detailLine({ ...picture, detail: 'first-frame' }, 2, 3, false)).toBe('2 of 3, first frame only, 18.4 MB');
    expect(detailLine({ ...picture, detail: 'drawing' }, 1, 1, true)).toBe('Drawing, 6000 × 4000, 18.4 MB');
  });
  it('reads and writes data rates', () => {
    expect([parseRate('2.7 Mbps'), parseRate('900 kbps'), parseRate('3'), parseRate('fast'), parseRate('1 kbps')]).toEqual([2700, 900, 3000, null, null]);
    expect([rateText(2700), rateText(900), rateText(12_000)]).toEqual(['2.7 Mbps', '900 kbps', '12 Mbps']);
  });
});
