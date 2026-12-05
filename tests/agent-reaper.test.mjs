/**
 * agent-reaper kills processes an agent's shell call leaked. Killing the wrong
 * thing is the failure that matters, so most cases here are ones it must
 * leave alone: a dev server a live session started with `&`, a process with no
 * agent marker, and a group that only needs a notification.
 *
 * The classifier is tested on snapshot fixtures. One end-to-end test (macOS
 * only) leaks a real `sleep` the same way the Bash tool does and checks that
 * --dry-run finds it; --dry-run never signals anything.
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

test('yes burners still running after their tool call are killed though the session lives', (t) => {
  const rows = [1, 2, 3].map((i) => ({ pid: 100 + i, cpu: 90, etime: 600000, taskfd: 'deleted', comm: 'yes' }));
  assert.deepEqual(classify(t, rows), ['kill 101', 'kill 102', 'kill 103']);
});

test('an exited session gets its whole group killed', (t) => {
  assert.deepEqual(classify(t, [{ pid: 7, pgid: 50, alive: '0' }, { pid: 8, pgid: 50, alive: '0' }]), ['kill g50']);
});

test('a dev server a live session started with & is left alone', (t) => {
  // A foreground call's output file is deleted when the call returns, so an
  // idle server looks just like a leak apart from its CPU.
  assert.deepEqual(classify(t, [{ pid: 7, cpu: 3, etime: 5000, taskfd: 'deleted', comm: 'node' }]), []);
  assert.deepEqual(classify(t, [{ pid: 7, cpu: 3, etime: 5000, taskfd: 'none', comm: 'node' }]), []);
  assert.deepEqual(classify(t, [{ pid: 7, cpu: 3, etime: 5000, taskfd: 'live', comm: 'node' }]), []);
});

test('no agent marker means no kill, only a CPU notification', (t) => {
  assert.deepEqual(classify(t, [{ pid: 7, marker: '0', alive: '0', taskfd: 'deleted', cpu: 99, etime: 9999 }]), ['notify 7']);
  assert.deepEqual(classify(t, [{ pid: 7, marker: '0', alive: '0', taskfd: 'deleted', cpu: 1, etime: 9999 }]), []);
});

test('an unknown session is never treated as exited', (t) => {
  assert.deepEqual(classify(t, [{ pid: 7, sid: '-', alive: '-' }]), []);
  // An empty session registry gives alive '-', not '0'.
  assert.deepEqual(classify(t, [{ pid: 7, alive: '-', taskfd: 'deleted' }]), []);
});

test('a runaway group in a live session notifies once for the group', (t) => {
  const rows = Array.from({ length: 25 }, (_, i) => ({ pid: 1000 + i, pgid: 43, comm: 'go' }));
  assert.deepEqual(classify(t, rows), ['notify g43']);
});

test('a CPU-burning orphan in a live session notifies, and only after 10 minutes', (t) => {
  assert.deepEqual(classify(t, [{ pid: 7, cpu: 95, etime: 601 }]), ['notify 7']);
  assert.deepEqual(classify(t, [{ pid: 7, cpu: 95, etime: 120 }]), []);
  assert.deepEqual(classify(t, [{ pid: 7, cpu: 95, etime: 120, taskfd: 'deleted' }]), []);
});

// A folder-name session id can be stale (a resumed session keeps the old
// id's folders), so only an id from the environment can mark a session exited.
test('end to end: a real leaked job from an exited session is found, a path-only id is not', { skip: process.platform !== 'darwin' }, async (t) => {
  const uid = process.getuid();
  mkdirSync(`/private/tmp/claude-${uid}`, { recursive: true });
  const base = mkdtempSync(path.join(`/private/tmp/claude-${uid}`, 'agent-reaper-test-'));
  const tasks = path.join(base, SID, 'tasks');
  mkdirSync(tasks, { recursive: true });
  const out = path.join(tasks, 'leak.output');
  const sessions = path.join(base, 'sessions');
  mkdirSync(sessions);
  writeFileSync(out, '');
  // A registry with one live session that is not SID: SID has exited.
  writeFileSync(path.join(sessions, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'other' }));

  // Like the Bash tool: a shell leading its own group backgrounds a job and
  // exits. node, not /bin/sleep: Apple binaries hide their environment.
  const leak = async (env) => {
    const job = `'${process.execPath}' -e 'setTimeout(() => {}, 300000)' 2>>'${out}' & echo $!`;
    const sh = spawn('/bin/sh', ['-c', job], { detached: true, stdio: ['ignore', 'pipe', 'ignore'], env });
    const pid = (await new Promise((r) => sh.stdout.once('data', r))).toString().trim();
    await new Promise((r) => sh.once('exit', r));
    t.after(() => { try { process.kill(Number(pid)); } catch {} });
    return sh.pid;
  };
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const { CLAUDE_CODE_SESSION_ID, CLAUDECODE, ...clean } = process.env;
  const withEnv = await leak({ ...clean, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: SID });
  const pathOnly = await leak(clean);
  rmSync(out); // Claude cleaned up the finished call

  const run = () => execFileSync(SCRIPT, ['--dry-run'], {
    encoding: 'utf8', env: { ...process.env, AGENT_REAPER_SESSIONS_DIR: sessions },
  });
  // launchd adopts the orphan asynchronously.
  let lines = [];
  for (let i = 0; i < 20; i++) {
    lines = run().split('\n');
    if (lines.some((l) => l.startsWith(`kill\tg${withEnv}\t`))) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.match(lines.find((l) => l.startsWith(`kill\tg${withEnv}\t`)) ?? '', new RegExp(`owning session ${SID} exited`));
  assert.equal(lines.find((l) => l.includes(`g${pathOnly}\t`)), undefined);
});
