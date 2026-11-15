// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { correctLens } from '../../../../packages/photo-imaging/src/lens';
import { denoise } from '../../../../packages/photo-imaging/src/denoise';
import {
  neutralRecipe,
  patchSchema,
  recipeSchema,
} from '../../../../packages/photo-model/src/model';

function fixture(w = 96, h = 64) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      data[i] = x * 2;
      data[i + 1] = y * 3;
      data[i + 2] = 90;
      data[i + 3] = 255;
    }
  return data;
}

function denoiseFixture(w: number, h: number, grayscale = false) {
  const data = Buffer.alloc(w * h * 4);
  let seed = 0x1234abcd;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const i = (y * w + x) * 4;
      const value = (x * 37 + y * 53 + (seed & 255)) & 255;
      data[i] = grayscale ? value : (value + x * 11) & 255;
      data[i + 1] = grayscale ? value : (value + y * 19) & 255;
      data[i + 2] = grayscale ? value : (value + x * 5 + y * 7) & 255;
      data[i + 3] = (x + 2 * y) % 6 === 0 ? 0 : 32 + ((seed >>> 8) % 224);
    }
  return data;
}

describe('correction defaults', () => {
  it('legacy recipes and partial patches remain compatible with correction defaults', () => {
    const r = recipeSchema.parse({ exposure: 1 });
    expect(r.lensDistortion).toBe(0);
    expect(r.noiseLuminance).toBe(0);
    expect(r.noiseColor).toBe(0);
    expect(patchSchema.parse({ noiseColor: 50 })).toEqual({ noiseColor: 50 });
    expect(() => patchSchema.parse({ noiseColor: 101 })).toThrow();
    expect(() => patchSchema.parse({ lensDistortion: Infinity })).toThrow();
  });
});

describe('lens correction', () => {
  it('zero corrections are exact identity; lens warp is bounded and does not mutate input', () => {
    const input = fixture(),
      original = Buffer.from(input),
      r = neutralRecipe();
    expect(correctLens(input, 96, 64, r)).toEqual(input);
    expect(denoise(input, 96, 64, 0, 0)).toEqual(input);
    for (const lensDistortion of [-100, 100]) {
      const out = correctLens(input, 96, 64, {
        ...r,
        lensDistortion,
        lensRed: 100,
        lensBlue: -100,
      });
      expect(out).not.toEqual(input);
      for (let i = 3; i < out.length; i += 4) expect(out[i]).toBe(255);
    }
    expect(input).toEqual(original);
  });

  it('corner illumination lifts edges while leaving the optical center unchanged', () => {
    const input = Buffer.alloc(65 * 65 * 4, 80);
    for (let i = 3; i < input.length; i += 4) input[i] = 255;
    const out = correctLens(input, 65, 65, {
      ...neutralRecipe(),
      lensVignette: 100,
    });
    expect(out[(32 * 65 + 32) * 4]).toBe(80);
    expect(out[0]).toBeGreaterThan(120);
  });

  it('chromatic alignment moves a color channel relative to green', () => {
    const w = 512,
      h = 64,
      input = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        input[i] = input[i + 1] = input[i + 2] = x < 400 ? 30 : 220;
        input[i + 3] = 255;
      }
    const out = correctLens(input, w, h, { ...neutralRecipe(), lensRed: -100 });
    const i = (32 * w + 400) * 4;
    expect(out[i]).toBeLessThan(out[i + 1]);
    expect(out[i + 1]).toBe(input[i + 1]);
  });
});

describe('denoise', () => {
  it('luminance denoising reduces noise while retaining a strong edge and alpha', () => {
    const w = 96,
      h = 64,
      input = Buffer.alloc(w * h * 4);
    let seed = 123;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        seed = (1664525 * seed + 1013904223) >>> 0;
        const value = (x < w / 2 ? 40 : 210) + (seed % 41) - 20;
        const i = (y * w + x) * 4;
        input[i] = input[i + 1] = input[i + 2] = value;
        input[i + 3] = 255;
      }
    const out = denoise(input, w, h, 100, 0);
    let before = 0,
      after = 0;
    for (let y = 4; y < h - 4; y++)
      for (let x = 4; x < 40; x++) {
        const i = (y * w + x) * 4;
        before += (input[i] - 40) ** 2;
        after += (out[i] - 40) ** 2;
      }
    expect(after < before * 0.6, `${after}/${before}`).toBe(true);
    expect(out[(32 * w + 48) * 4] - out[(32 * w + 47) * 4]).toBeGreaterThan(140);
    for (let i = 3; i < out.length; i += 4) expect(out[i]).toBe(input[i]);
  });

  it('color denoising reduces chroma speckles without removing luminance structure', () => {
    const w = 64,
      h = 48,
      input = Buffer.alloc(w * h * 4);
    let seed = 8;
    for (let i = 0; i < input.length; i += 4) {
      seed = (1664525 * seed + 1013904223) >>> 0;
      const n = (seed % 41) - 20;
      input[i] = 128 + n;
      input[i + 1] = 128;
      input[i + 2] = 128 - n;
      input[i + 3] = 255;
    }
    const out = denoise(input, w, h, 0, 100);
    let before = 0,
      after = 0;
    for (let i = 0; i < input.length; i += 4) {
      before += (input[i] - input[i + 2]) ** 2;
      after += (out[i] - out[i + 2]) ** 2;
      const y = (b: Buffer) => 0.299 * b[i] + 0.587 * b[i + 1] + 0.114 * b[i + 2];
      expect(Math.abs(y(out) - y(input)) < 2).toBe(true);
    }
    expect(after < before * 0.6).toBe(true);
  });

  it('preserves exact bytes for each mode, image borders, alpha, tiny crops, and grayscale', () => {
    const cases = [
      {
        name: 'luminance only',
        width: 7,
        height: 5,
        input: denoiseFixture(7, 5),
        luminance: 48,
        color: 0,
        expected: '7a9cc35cc38bb99050efb56f3458190eaac87c122ce210baed3e86252899788d',
      },
      {
        name: 'color only',
        width: 7,
        height: 5,
        input: denoiseFixture(7, 5),
        luminance: 0,
        color: 60,
        expected: '23e8d4798d370f85caa920dc0b3c91af387c29aa1a940922e533c0be28f03ec8',
      },
      {
        name: 'combined',
        width: 7,
        height: 5,
        input: denoiseFixture(7, 5),
        luminance: 35,
        color: 70,
        expected: 'dd05b3ec352e5749cb11ab51facb80d2e0f495fd5aaf8e7b5460dde604fef03d',
      },
      {
        name: 'one pixel',
        width: 1,
        height: 1,
        input: Buffer.from([24, 72, 220, 255]),
        luminance: 100,
        color: 100,
        expected: '05d7533ed32279acbac68659116206305779cf3d49f478f66946995537674a17',
      },
      {
        name: 'grayscale with transparency',
        width: 9,
        height: 4,
        input: denoiseFixture(9, 4, true),
        luminance: 50,
        color: 50,
        expected: 'd9239cf5454d0faea74bbc4b4035d990a9fd58deff20797a623907dcc16eb564',
      },
    ];

    for (const testCase of cases) {
      const output = denoise(
        testCase.input,
        testCase.width,
        testCase.height,
        testCase.luminance,
        testCase.color,
      );
      const digest = createHash('sha256').update(output).digest('hex');
      expect(digest, testCase.name).toBe(testCase.expected);
    }
  });
});
