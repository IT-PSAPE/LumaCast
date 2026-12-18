#!/usr/bin/env node

// Per-area coverage table from coverage/coverage-summary.json (Vitest json-summary).
// An area is one apps/<name> or packages/<name> directory. Prints to stdout and, in
// GitHub Actions, appends to the step summary. `--json` prints the aggregate as JSON
// for local inspection.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// The workflow suite measures all source, including unexecuted files.
// Check the overall baseline as well as the critical files below so gains in
// one workspace cannot conceal loss of a recovery or trust-boundary test.
const COVERAGE_FLOOR = { lines: 9, statements: 8, functions: 6, branches: 5 };
const CRITICAL_FILES = [
  'apps/cast/main/deck-bundle-archive.ts',
  'apps/cast/main/stream/quit-gate.ts',
  'apps/cast/renderer/application/stream/use-stream-runtime-start.ts',
  'apps/cast/renderer/contexts/slide/use-slide-output.ts',
  'apps/cloud/main/suite/github-allowlist.ts',
  'apps/cloud/main/suite/manifest-verify.ts',
  'packages/desktop/src/renderer-recovery.ts',
  'packages/persistence-sqlite/src/migrations/runner.ts',
  'packages/persistence-sqlite/src/project-backup-restore.ts',
  'packages/stream-host/src/project-validation.ts',
  'packages/stream-host/src/recording-store.ts',
  'packages/stream-model/src/scene-reference-graph.ts',
];
const METRICS = ['lines', 'statements', 'functions', 'branches'];

function areaOf(relative) {
  const [group, name] = relative.split('/');
  return group === 'apps' || group === 'packages' ? `${group}/${name}` : null;
}

export function aggregate(summary) {
  const areas = new Map();
  for (const [file, metrics] of Object.entries(summary)) {
    if (file === 'total') continue;
    const area = areaOf(path.relative(ROOT, file).split(path.sep).join('/'));
    if (!area) continue;
    const entry = areas.get(area) ?? Object.fromEntries(METRICS.map((metric) => [metric, { covered: 0, total: 0 }]));
    for (const metric of METRICS) {
      entry[metric].covered += metrics[metric].covered;
      entry[metric].total += metrics[metric].total;
    }
    areas.set(area, entry);
  }
  return [...areas.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([area, entry]) => ({
      area,
      ...Object.fromEntries(METRICS.map((metric) => [metric, entry[metric].total === 0 ? 100 : Math.floor((entry[metric].covered / entry[metric].total) * 1000) / 10])),
    }));
}

function render(rows, total) {
  const head = `| Area | ${METRICS.join(' | ')} |\n| --- | ${METRICS.map(() => '---:').join(' | ')} |`;
  const body = rows.map((row) => `| ${row.area} | ${METRICS.map((metric) => `${row[metric]}%`).join(' | ')} |`);
  body.push(`| **total** | ${METRICS.map((metric) => `${total[metric].pct}%`).join(' | ')} |`);
  return `${head}\n${body.join('\n')}\n`;
}

function main(argv) {
  const file = path.join(ROOT, 'coverage', 'coverage-summary.json');
  if (!fs.existsSync(file)) {
    process.stderr.write('No coverage/coverage-summary.json; run `npm run test:coverage` first.\n');
    return 1;
  }
  const summary = JSON.parse(fs.readFileSync(file, 'utf8'));
  const rows = aggregate(summary);
  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    return 0;
  }
  const table = render(rows, summary.total);
  process.stdout.write(`\nCoverage by area\n\n${table}`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Coverage by area\n\n${table}\n`);
  const errors = [];
  function checkCoverage(label, metrics, floors) {
    for (const [metric, floor] of Object.entries(floors)) {
      const value = metrics?.[metric]?.pct;
      if (!Number.isFinite(value) || value < floor) {
        errors.push(`${label}: ${metric} coverage ${value ?? 'missing'} (minimum ${floor}%)`);
      }
    }
  }
  checkCoverage('Whole workspace', summary.total, COVERAGE_FLOOR);
  for (const file of CRITICAL_FILES) {
    checkCoverage(file, summary[path.join(ROOT, file)], { lines: 65, branches: 40 });
  }
  for (const error of errors) process.stderr.write(`${error}\n`);
  return errors.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
