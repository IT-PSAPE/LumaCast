import { expect, it, vi } from 'vitest';
import { BrowserFramePump } from '../../../packages/stream-host/src/browser-frame-pump';

function paint(value: number) {
  return { isEmpty: () => false, toJPEG: vi.fn(() => Buffer.from([value])) };
}

it('encodes only the latest paint after the consumer releases its outstanding frame', () => {
  const sent: Array<{ value: number; sequence: number }> = [];
  const pump = new BrowserFramePump((frame, sequence) => {
    sent.push({ value: new Uint8Array(frame)[0], sequence });
    return true;
  });
  const first = paint(1), middle = paint(2), last = paint(3);
  pump.paint(first);
  pump.paint(middle);
  pump.paint(last);
  expect(sent.map((frame) => frame.value)).toEqual([1]);
  expect(middle.toJPEG).not.toHaveBeenCalled();
  expect(last.toJPEG).not.toHaveBeenCalled();
  pump.acknowledge(sent[0].sequence + 1);
  expect(sent).toHaveLength(1);
  pump.acknowledge(sent[0].sequence);
  expect(sent.map((frame) => frame.value)).toEqual([1, 3]);
  expect(last.toJPEG).toHaveBeenCalledWith(90);
  pump.acknowledge(sent[0].sequence);
  expect(sent).toHaveLength(2);
});

it('drops inactive and disposed paints and recovers from a failed send', () => {
  const send = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  const pump = new BrowserFramePump(send);
  const image = paint(4);
  pump.paint(image);
  pump.paint(image);
  expect(send).toHaveBeenCalledTimes(2);
  const sequence = send.mock.calls[1][1] as number;
  pump.paint(paint(5));
  pump.setActive(false);
  pump.acknowledge(sequence);
  pump.paint(image);
  expect(send).toHaveBeenCalledTimes(2);
  pump.setActive(true);
  pump.paint(image);
  expect(send).toHaveBeenCalledTimes(3);
  pump.dispose();
  pump.acknowledge(send.mock.calls[2][1] as number);
  pump.paint(image);
  expect(send).toHaveBeenCalledTimes(3);
});

it('ignores empty or invalidated images without blocking future paints', () => {
  const send = vi.fn(() => true);
  const pump = new BrowserFramePump(send);
  pump.paint({ isEmpty: () => true, toJPEG: vi.fn() });
  pump.paint({ isEmpty: () => false, toJPEG: () => { throw new Error('closed'); } });
  pump.paint(paint(9));
  expect(send).toHaveBeenCalledOnce();
});
