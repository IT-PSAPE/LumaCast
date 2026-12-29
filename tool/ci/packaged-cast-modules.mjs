#!/usr/bin/env node
// Loads every package that the main process of a packaged LumaCast names, in the
// Electron it ships with. apps/cast/electron-builder.yml leaves files out of
// them that nothing should need, and the unit tests never see the package.
//
//   node tool/ci/packaged-cast-modules.mjs [folder with the unpacked app]
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import Module, { isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);

/** The program and the resources of the app electron-builder left in `output`. */
function unpackedApp(output) {
  const places = {
    linux: [/^linux.*unpacked$/, 'lumacast', 'resources'],
    win32: [/^win.*unpacked$/, 'LumaCast.exe', 'resources'],
    darwin: [/^mac/, 'LumaCast.app/Contents/MacOS/LumaCast', 'LumaCast.app/Contents/Resources'],
  };
  const [folder, program, resources] = places[process.platform];
  const found = fs.readdirSync(output).filter((name) => folder.test(name) && fs.existsSync(path.join(output, name, program)));
  assert.equal(found.length, 1, `Expected one unpacked app in ${output}, found ${found.length}.`);
  return { program: path.join(output, found[0], program), resources: path.join(output, found[0], resources) };
}

function pdfSaying(text) {
  const content = `BT /F1 12 Tf 10 50 Td (${text}) Tj ET`;
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${content.length}>>stream\n${content}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
  ];
  let pdf = '%PDF-1.4\n', table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  objects.forEach((object, i) => {
    table += `${String(pdf.length).padStart(10, '0')} 00000 n \n`;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  return Buffer.from(`${pdf}${table}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${pdf.length}\n%%EOF`);
}

/** Runs inside the packaged Electron. */
async function load(resources) {
  const built = path.join(resources, 'app.asar', 'out', 'main');
  const code = fs.readdirSync(built, { recursive: true }).filter((name) => name.endsWith('.js')).map((name) => fs.readFileSync(path.join(built, name), 'utf8')).join('\n');
  // Loaded from where the app does it and the way it does it: a package can hold different files for each way.
  const inside = new Module(path.join(built, 'index.js'));
  inside.filename = inside.id;
  inside.paths = Module._nodeModulePaths(built);
  inside._compile('module.exports = { require, import: (name) => import(name) };', inside.filename);
  const { require } = inside.exports;
  const named = [...code.matchAll(/\b(require(?:\$\d+)?|import)\("([^".][^"]*)"\)/g)].filter(([, , name]) => name !== 'electron' && !isBuiltin(name));
  const names = new Set(named.map(([, , name]) => name));
  for (const expected of ['sharp', 'openai', '@anthropic-ai/sdk', '@lumacast/ndi-native', 'pdf-parse/lib/pdf-parse.js', '@hyzyla/pdfium']) {
    assert.ok(names.has(expected), `The main process no longer names ${expected}. Found ${[...names].join(', ')}.`);
  }
  for (const [, way, name] of named) assert.ok(way === 'import' ? await inside.exports.import(name) : require(name), name);

  // These pick some of their files only when they are used.
  const pdf = pdfSaying('LumaCast');
  assert.equal((await require('pdf-parse/lib/pdf-parse.js')(Uint8Array.from(pdf))).text.trim(), 'LumaCast');
  const document = await (await require('@hyzyla/pdfium').PDFiumLibrary.init()).loadDocument(pdf);
  assert.equal(document.getPageCount(), 1);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>';
  const drawn = new (require('@resvg/resvg-js').Resvg)(svg).render().asPng();
  assert.equal((await require('sharp')(drawn).metadata()).width, 8);
  process.stdout.write(`The packaged LumaCast loads ${names.size} packages (Electron ${process.versions.electron}, ${process.platform} ${process.arch}).\n`);
}

if (process.argv[2] === '--inside') {
  await load(process.argv[3]);
} else {
  const { program, resources } = unpackedApp(path.resolve(process.argv[2] ?? 'apps/cast/dist'));
  const result = spawnSync(program, [self, '--inside', resources], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 60_000 });
  process.stdout.write(result.stdout ?? '');
  if (result.error) throw result.error;
  // Sharp mixed up with the system's GLib (tool/separate-glib.mjs) may get this far, complaining.
  const mixed = result.stderr?.includes('GLib-GObject-CRITICAL');
  if (result.status !== 0 || mixed) {
    process.stderr.write(result.stderr ?? '');
    process.stderr.write(`The packaged LumaCast cannot load its packages (${mixed ? 'sharp uses the GLib of the system' : result.signal ?? `exit ${result.status}`}).\n`);
    process.exitCode = 1;
  }
}
