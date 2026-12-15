// Runs the packed app. Prints one line about the outcome and nothing else: this log is public.
import { createDecipheriv } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLASS = '(source( \\((HTTP \\d{3}|timed out)\\))?|data check|content check|page|upload|site|clock|settings|timeout|bundle|other)';
const OK = new RegExp('^(ok|skip|fail: ' + CLASS + '(, stale)?)$');
// A failure that passes by itself (the source is down or busy, an answer looks wrong) does not fail the job, so an
// outage does not raise a failure notice every few minutes. Once the published copy has grown old the program adds
// ", stale", and the job does fail. A refused key (HTTP 401 / 403) fails the job at once.
const QUIET_FAIL = /^fail: (source( \((HTTP (5\d\d|429|408)|timed out)\))?|data check|site)$/;
let line = 'fail: other', dir = '';
try {
  let files, cfg;
  try {
    const key = Buffer.from(process.env.APP_KEY || '', 'hex');
    const b = fs.readFileSync(new URL('./app.bin', import.meta.url));
    if (key.length !== 32 || b.length < 33 || b.subarray(0, 4).toString('latin1') !== 'MPA1') throw new Error('bundle');
    const d = createDecipheriv('aes-256-gcm', key, b.subarray(4, 16));
    d.setAAD(b.subarray(0, 4));
    d.setAuthTag(b.subarray(b.length - 16));
    files = JSON.parse(gunzipSync(Buffer.concat([d.update(b.subarray(16, b.length - 16)), d.final()])).toString('utf8'));
  } catch { line = 'fail: bundle'; throw new Error('bundle'); }
  try { cfg = JSON.parse(process.env.SETTINGS || ''); } catch { line = 'fail: settings'; throw new Error('settings'); }
  if (process.env.NOW === 'true') cfg.SKIP_IF_FRESH_MIN = 0;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'r-'));
  for (const [n, v] of Object.entries(files)) fs.writeFileSync(path.join(dir, path.basename(n)), Buffer.from(v, 'base64'));
  fs.writeFileSync(path.join(dir, 's.json'), JSON.stringify(cfg), { mode: 0o600 });
  const env = { ...process.env };
  delete env.APP_KEY;
  delete env.SETTINGS;
  // a little longer than the program's own limit for a whole run (8 minutes), so that it can stop tidily by itself
  const r = spawnSync(process.execPath, [path.join(dir, 'publish_live.mjs'), '--config', path.join(dir, 's.json'), '--quiet'],
    { env, encoding: 'utf8', timeout: 8.5 * 60000, killSignal: 'SIGKILL', windowsHide: true });
  const last = String(r.stdout || '').split('\n').map((x) => x.trim()).filter(Boolean).pop() || '';
  if (OK.test(last)) line = last;
  else if (r.error && r.error.code === 'ETIMEDOUT') line = 'fail: timeout';
} catch { /* "line" already says what failed */ }
try { if (dir) fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the machine is thrown away anyway */ }
console.log(line);
process.exitCode = /^(ok|skip)$/.test(line) || QUIET_FAIL.test(line) ? 0 : 1;
