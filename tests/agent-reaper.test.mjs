/**
 * agent-reaper kills processes an agent's shell call leaked. Killing the wrong
 * thing is the failure that matters, so most cases here are ones it must
 * leave alone: a dev server a live session started with `&`, a process with no
 * agent marker, and a group that only needs a notification.
 *
 * The classifier is tested on snapshot fixtures. One end-to-end test leaks a
 * real `sleep` the same way the Bash tool does and checks that --dry-run
 * finds it; --dry-run never signals anything.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(repoRoot, 'dot_local/bin/executable_agent-reaper');

const SID = '11111111-2222-3333-4444-555555555555';

// pid pgid cpu etime sid alive marker taskfd comm
const row = (o) => [o.pid, o.pgid ?? 900, o.cpu ?? 0, o.etime ?? 60, o.sid ?? SID,
  o.alive ?? '1', o.marker ?? '1', o.taskfd ?? 'none', o.comm ?? 'cmd'].join('\t');

function classify(t, rows) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-reaper-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'snap.tsv');
  writeFileSync(file, rows.map(row).join('\n') + '\n');
  const out = execFileSync(SCRIPT, ['--classify', file], { encoding: 'utf8' }).trim();
  return out ? out.split('\n').map((l) => l.split('\t').slice(0, 2).join(' ')) : [];
}

test('yes burners holding a deleted task file are killed though the session lives', (t) => {
  const rows = [1, 2, 3].map((i) => ({ pid: 100 + i, cpu: 90, etime: 600000, taskfd: 'deleted', comm: 'yes' }));
  assert.deepEqual(classify(t, rows), ['kill 101', 'kill 102', 'kill 103']);
});

test('an exited session gets its whole group killed', (t) => {
  assert.deepEqual(classify(t, [{ pid: 7, pgid: 50, alive: '0' }, { pid: 8, pgid: 50, alive: '0' }]), ['kill g50']);
});

test('a dev server a live session started with & is left alone', (t) => {
  assert.deepEqual(classify(t, [{ pid: 7, cpu: 3, etime: 5000, taskfd: 'none', comm: 'node' }]), []);
  assert.deepEqual(classify(t, [{ pid: 7, cpu: 3, etime: 5000, taskfd: 'live', comm: 'node' }]), []);
});

test('no agent marker means no action, however bad it looks', (t) => {
  assert.deepEqual(classify(t, [{ pid: 7, marker: '0', alive: '0', taskfd: 'deleted', cpu: 99, etime: 9999 }]), []);
});

test('an unknown session is never treated as exited', (t) => {
  assert.deepEqual(classify(t, [{ pid: 7, sid: '-', alive: '-' }]), []);
});

test('a runaway group in a live session notifies once for the group', (t) => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ pid: 1000 + i, pgid: 43, comm: 'go' }));
  assert.deepEqual(classify(t, rows), ['notify g43']);
});

test('a CPU-burning orphan in a live session notifies, and only after 10 minutes', (t) => {
  assert.deepEqual(classify(t, [{ pid: 7, cpu: 95, etime: 601 }]), ['notify 7']);
  assert.deepEqual(classify(t, [{ pid: 7, cpu: 95, etime: 120 }]), []);
});

test('end to end: a real leaked job holding a deleted task file is found', async (t) => {
  const uid = process.getuid();
  const base = mkdtempSync(path.join(`/private/tmp/claude-${uid}`, 'agent-reaper-test-'));
  const tasks = path.join(base, SID, 'tasks');
  mkdirSync(tasks, { recursive: true });
  const out = path.join(tasks, 'leak.output');
  const sessions = path.join(base, 'sessions');
  mkdirSync(sessions);
  writeFileSync(out, '');
  // The owning session is alive, as it was for the yes burners.
  writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: SID }));

  // Like the Bash tool: a shell leading its own group backgrounds a job and exits.
  const sh = spawn('/bin/sh', ['-c', `sleep 300 2>>'${out}' & echo $!`], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const leaked = (await new Promise((r) => sh.stdout.once('data', r))).toString().trim();
  await new Promise((r) => sh.once('exit', r));
  t.after(() => {
    try { process.kill(Number(leaked)); } catch {}
    rmSync(base, { recursive: true, force: true });
  });
  rmSync(out); // Claude cleaned up the finished task

  const run = () => execFileSync(SCRIPT, ['--dry-run'], {
    encoding: 'utf8', env: { ...process.env, AGENT_REAPER_SESSIONS_DIR: sessions },
  });
  // launchd adopts the orphan asynchronously.
  let found = '';
  for (let i = 0; i < 20 && !found; i++) {
    found = run().split('\n').find((l) => l.startsWith(`kill\t${leaked}\t`)) ?? '';
    if (!found) await new Promise((r) => setTimeout(r, 100));
  }
  assert.match(found, /holds a finished task's output file/);
  process.kill(Number(leaked), 0); // --dry-run left it running
});
