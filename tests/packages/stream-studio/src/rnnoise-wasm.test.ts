// @vitest-environment node
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadRnnoiseWasm } from '../../../../packages/stream-studio/src/audio/rnnoise-wasm';

const resolveAsset = createRequire(import.meta.url).resolve;
const asset = (name: string) => readFileSync(resolveAsset(`@sapphi-red/web-noise-suppressor/${name}`));
const dataUrl = (bytes: Buffer) => `data:application/wasm;base64,${bytes.toString('base64')}`;
const regular = asset('rnnoise.wasm');
const simd = asset('rnnoise_simd.wasm');
const urls = { url: dataUrl(regular), simdUrl: dataUrl(simd) };

afterEach(() => vi.restoreAllMocks());

describe('embedded RNNoise WebAssembly', () => {
  it('decodes and compiles the supported variant without a network request', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('fetch is forbidden'));
    const expected = WebAssembly.validate(simd) ? simd : regular;
    const binary = await loadRnnoiseWasm(urls);
    expect(Buffer.from(binary)).toEqual(expected);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('falls back to the regular binary when SIMD is unavailable', async () => {
    vi.spyOn(WebAssembly, 'validate').mockReturnValueOnce(false);
    expect(Buffer.from(await loadRnnoiseWasm(urls))).toEqual(regular);
  });

  it('rejects non-embedded or invalid data', async () => {
    await expect(loadRnnoiseWasm({ ...urls, simdUrl: '/rnnoise.wasm' })).rejects.toThrow('embedded WebAssembly');
    await expect(loadRnnoiseWasm({ ...urls, simdUrl: 'data:application/wasm;base64,!!' })).rejects.toThrow();
  });

  it('reports compilation failures before creating a worklet node', async () => {
    vi.spyOn(WebAssembly, 'compile').mockRejectedValue(new Error('Compilation blocked'));
    await expect(loadRnnoiseWasm(urls)).rejects.toThrow('Compilation blocked');
  });
});
