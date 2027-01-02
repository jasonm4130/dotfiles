import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const WRAPPER = path.join(ROOT, 'dot_local', 'libexec', 'sccache-wrapper', 'executable_sccache');
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

// A sandbox cannot be applied inside another one, nor anywhere but macOS.
const canSandbox = spawnSync(SANDBOX_EXEC, ['-p', '(version 1)(allow default)', '/usr/bin/true']).status === 0
  ? {}
  : { skip: 'sandbox-exec cannot run here' };

// Inside a sandbox that already blocks loopback, the wrapper rightly skips sccache.
const canConnect = /not permitted/.test(
  spawnSync('/bin/bash', ['-c', ': < /dev/tcp/127.0.0.1/1'], { encoding: 'utf8' }).stderr,
) ? { skip: 'loopback connections are blocked here' } : {};

function script(file, body) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

// A HOME with a stand-in compiler and, unless told otherwise, a stand-in sccache
// that names itself and then runs the compiler, as the real one does on a miss.
function fixture(t, { sccache = true } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), 'sccache-wrapper-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  if (sccache) {
    script(
      path.join(home, '.local/share/mise/installs/sccache/0.0.1/sccache-v0.0.1-test/sccache'),
      'echo "via-sccache ignore=$SCCACHE_IGNORE_SERVER_IO_ERROR"\nexec "$@"',
    );
  }
  return { home, rustc: script(path.join(home, 'rustc'), 'echo "compiled $*"\nexit "${FAKE_RC:-0}"') };
}

// Nothing listens here (tcpmux, a reserved port), so an unsandboxed probe is refused.
const PORT = 1;

function run({ home, rustc }, { sandboxed = false, env = {} } = {}) {
  const cmd = ['/bin/bash', WRAPPER, rustc, '--crate-name', 'a b'];
  const profile = `(version 1)(allow default)(deny network-outbound (remote ip "localhost:${PORT}"))`;
  const argv = sandboxed ? [SANDBOX_EXEC, '-p', profile, ...cmd] : cmd;
  return spawnSync(argv[0], argv.slice(1), {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: home, SCCACHE_SERVER_PORT: String(PORT), ...env },
  });
}

const VIA_SCCACHE = 'via-sccache ignore=1\ncompiled --crate-name a b\n';
const DIRECT = 'compiled --crate-name a b\n';

test('sccache wrapper uses sccache, told to compile locally if its server is unreachable', canConnect, (t) => {
  const res = run(fixture(t));
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, VIA_SCCACHE);
  // bash reads errexit from an exported SHELLOPTS; the refused probe must not end the script.
  assert.equal(run(fixture(t), { env: { SHELLOPTS: 'errexit' } }).stdout, VIA_SCCACHE);
});

test('sccache wrapper runs the compiler directly when sccache is not installed', (t) => {
  const res = run(fixture(t, { sccache: false }));
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, DIRECT);
});

test('sccache wrapper runs the compiler directly when a sandbox blocks the server port', canSandbox, (t) => {
  const fx = fixture(t);
  const res = run(fx, { sandboxed: true });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, DIRECT);
  assert.equal(res.stderr, '');
  assert.equal(run(fx, { sandboxed: true, env: { FAKE_RC: '101' } }).status, 101);
});

test('sccache wrapper leaves a Unix-socket server to sccache when TCP is blocked', canSandbox, (t) => {
  const res = run(fixture(t), { sandboxed: true, env: { SCCACHE_SERVER_UDS: '/tmp/sccache-test.sock' } });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, VIA_SCCACHE);
});

test('sccache wrapper honours SCCACHE_IGNORE_SERVER_IO_ERROR=0 when TCP is blocked', canSandbox, (t) => {
  const res = run(fixture(t), { sandboxed: true, env: { SCCACHE_IGNORE_SERVER_IO_ERROR: '0' } });
  assert.equal(res.stdout, VIA_SCCACHE.replace('ignore=1', 'ignore=0'));
});
