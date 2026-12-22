// Stands in for the Codex command-line tool, so no test ever starts the real
// one. FAKE_CODEX is a folder: `plan.json` says how to behave, and what the
// tool was asked is appended to `log`.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const folder = process.env.FAKE_CODEX;
const plan = JSON.parse(fs.readFileSync(path.join(folder, 'plan.json'), 'utf8'));
const log = (entry) => fs.appendFileSync(path.join(folder, 'log'), `${JSON.stringify(entry)}\n`);
const args = process.argv.slice(2);
log({ pid: process.pid, args, cwd: process.cwd(), files: fs.readdirSync('.'), token: process.env.LUMACAST_CHAT_TOKEN ?? null });

if (args[0] === 'login') {
  if (args[1] === 'status') process.exit(fs.existsSync(path.join(folder, 'signed-in')) ? 0 : 1);
  if (plan.login === 'hang') setInterval(() => {}, 1000);
  else {
    if (plan.login === 'ok') fs.writeFileSync(path.join(folder, 'signed-in'), '');
    process.exit(0);
  }
} else if (plan.start === 'crash') {
  process.exit(2);
} else {
  if (plan.child) log({ child: spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true }).pid });
  if (plan.stubborn) process.on('SIGTERM', () => {});
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const results = {
    'model/list': { data: [
      { model: 'other', displayName: 'Other', hidden: false, isDefault: false, defaultReasoningEffort: 'low' },
      { model: 'hidden', displayName: 'Hidden', hidden: true, isDefault: false, defaultReasoningEffort: 'low' },
      { model: 'main', displayName: 'Main', hidden: false, isDefault: true, defaultReasoningEffort: 'medium' },
    ], nextCursor: null },
    'config/read': { config: { mcp_servers: { 'my-files': {} } } },
    'thread/start': { thread: { id: 't1' } },
  };
  send('noise that is not a message');
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params, result, error } = JSON.parse(line);
    if (method === undefined) {
      log({ answer: result ?? null, refused: error !== undefined });
      for (const message of plan.afterAnswer?.[id] ?? []) send(message);
      return;
    }
    log({ method, params });
    if (id === undefined) return;
    if (plan.refuse?.[method]) return send({ id, error: { message: plan.refuse[method] } });
    send({ id, result: results[method] ?? {} });
    if (method === 'turn/start') {
      for (const message of plan.turn ?? []) send(message);
      if (plan.exitDuringTurn) process.exit(1);
    }
  }).on('close', () => { if (!plan.stubborn) process.exit(0); });
}
