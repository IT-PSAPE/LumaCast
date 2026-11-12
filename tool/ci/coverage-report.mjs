#!/usr/bin/env node

// Per-area coverage table from coverage/coverage-summary.json (Vitest json-summary).
// An area is one apps/<name> or packages/<name> directory. Prints to stdout and, in
// GitHub Actions, appends to the step summary. `--json` prints the aggregate as JSON
// (used when choosing thresholds). Thresholds themselves live in vitest.config.ts.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// Repo-wide floor, 3 points under the 2026-11-12 measurement (72.93 statements, 76.29 lines,
// 67.45 functions, 66.89 branches). Per-area floors live in vitest.config.ts. Ratchet up only.
export const COVERAGE_FLOOR = { lines: 73, statements: 69, functions: 64, branches: 63 };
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
  const below = METRICS.filter((metric) => summary.total[metric].pct < COVERAGE_FLOOR[metric]);
  for (const metric of below) process.stderr.write(`Repo-wide ${metric} coverage ${summary.total[metric].pct}% is below the ${COVERAGE_FLOOR[metric]}% floor.\n`);
  return below.length > 0 ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
