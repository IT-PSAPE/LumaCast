#!/usr/bin/env node
// Makes one small picture with the addon and sharp out of a packaged Lumaflux,
// in the Electron it ships with. electron-builder compiles the addon again for
// that Electron, so the unit tests say nothing about the one users get. It also
// loads every other package the main process asks for: electron-builder.yml
// leaves files out of them that nothing should need.
//
//   node tool/ci/packaged-photo-engine.mjs [folder with the unpacked app]
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);

/** The program and the resources of the app electron-builder left in `output`. */
function unpackedApp(output) {
  const places = {
    linux: [/^linux.*unpacked$/, 'lumaflux', 'resources'],
    win32: [/^win.*unpacked$/, 'Lumaflux.exe', 'resources'],
    darwin: [/^mac/, 'Lumaflux.app/Contents/MacOS/Lumaflux', 'Lumaflux.app/Contents/Resources'],
  };
  const [folder, program, resources] = places[process.platform];
  const found = fs.readdirSync(output).filter((name) => folder.test(name) && fs.existsSync(path.join(output, name, program)));
  assert.equal(found.length, 1, `Expected one unpacked app in ${output}, found ${found.length}.`);
  return { program: path.join(output, found[0], program), resources: path.join(output, found[0], resources) };
}

/** Runs inside the packaged Electron. */
async function draw(resources) {
  const require = createRequire(path.join(resources, 'app.asar', 'package.json'));
  const native = require('@lumacast/photo-native'), sharp = require('sharp');
  const width = 64, height = 48;
  const file = await sharp({ create: { width, height, channels: 3, background: '#808080' } }).png().toBuffer();
  const data = await sharp(file).removeAlpha().raw().toBuffer();
  const curve = Float32Array.from({ length: 256 }, (_, i) => (i / 255) ** 2.2);
  const photo = await native.openPixels({
    data, width, height, channels: 3, sixteenBit: false, curves: [curve, curve, curve],
    matrix: [0.4124, 0.3576, 0.1805, 0.2126, 0.7152, 0.0722, 0.0193, 0.1192, 0.9505], fullWidth: width, fullHeight: height,
  }, 'interactive');
  const picture = await native.render(photo.handle, { exposure: 1 }, { maxEdge: 32, channels: 3 }, 'interactive');
  const jpeg = await sharp(picture.data, { raw: { width: picture.width, height: picture.height, channels: 3 } }).jpeg().toBuffer();
  const { info, data: seen } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [32, 24]);
  assert.ok(seen[0] > 150 && seen[0] < 230, `One stop more should make grey 128 lighter, not ${seen[0]}.`);
  // An error raised in C++ has to arrive as one.
  await assert.rejects(native.openRaw(self, false, null, 'interactive'));
  await load(resources, require);
  process.stdout.write(`The packaged photo engine works (Electron ${process.versions.electron}, ${process.platform} ${process.arch}).\n`);
}

/** Loads what the built main process names, and reads a document with pdf-parse, which picks its copy of pdf.js then. */
async function load(resources, require) {
  const built = path.join(resources, 'app.asar', 'out', 'main');
  const code = fs.readdirSync(built, { recursive: true }).filter((name) => name.endsWith('.js')).map((name) => fs.readFileSync(path.join(built, name), 'utf8')).join('\n');
  const names = new Set([...code.matchAll(/\b(?:require|import)\("([^".][^"]*)"\)/g)].map(([, name]) => name).filter((name) => name !== 'electron' && !isBuiltin(name)));
  // The SDKs of the providers are asked for by another name of `require`.
  for (const name of [...names, '@anthropic-ai/sdk', 'openai']) assert.ok(require(name), name);
  assert.ok(names.has('sharp') && names.has('pdf-parse/lib/pdf-parse.js') && names.has('mammoth'), `Found only ${[...names].join(', ')}.`);
  const text = 'BT /F1 12 Tf 10 50 Td (Lumaflux) Tj ET';
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${text.length}>>stream\n${text}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ];
  let pdf = '%PDF-1.4\n', table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  objects.forEach((object, i) => {
    table += `${String(pdf.length).padStart(10, '0')} 00000 n \n`;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  pdf += `${table}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${pdf.length}\n%%EOF`;
  assert.equal((await require('pdf-parse/lib/pdf-parse.js')(Uint8Array.from(Buffer.from(pdf)))).text.trim(), 'Lumaflux');
}

if (process.argv[2] === '--inside') {
  await draw(process.argv[3]);
} else {
  const { program, resources } = unpackedApp(path.resolve(process.argv[2] ?? 'apps/flux/dist'));
  const result = spawnSync(program, [self, '--inside', resources], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 60_000 });
  process.stdout.write(result.stdout ?? '');
  if (result.error) throw result.error;
  // Sharp mixed up with the system's GLib (tool/separate-glib.mjs) may get this far, complaining.
  const mixed = result.stderr?.includes('GLib-GObject-CRITICAL');
  if (result.status !== 0 || mixed) {
    process.stderr.write(result.stderr ?? '');
    process.stderr.write(`The packaged photo engine does not work (${mixed ? 'sharp uses the GLib of the system' : result.signal ?? `exit ${result.status}`}).\n`);
    process.exitCode = 1;
  }
}
