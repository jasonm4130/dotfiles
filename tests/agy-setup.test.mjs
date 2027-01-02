import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const HOOK_PATH = path.join(ROOT, 'dot_local', 'bin', 'executable_agy-hc-resume');
const GUARD_PATH = path.join(ROOT, 'dot_local', 'bin', 'executable_agy-guard-command');
const HOOKS_TMPL_PATH = path.join(ROOT, 'dot_gemini', 'private_config', 'hooks.json.tmpl');
const ZSHENV_PATH = path.join(ROOT, 'dot_zshenv');

const zshOnly = spawnSync('zsh', ['-f', '-c', 'exit 0']).status === 0
  ? {}
  : { skip: 'zsh is not installed on this machine' };

test('agy-hc-resume is a no-op returning {} when OSC7577_TOKEN is unset', () => {
  const res = spawnSync('sh', [HOOK_PATH], {
    input: JSON.stringify({ conversationId: 'conv-123', cwd: '/tmp' }),
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  });
  assert.equal(res.status, 0);
  assert.deepEqual(JSON.parse(res.stdout), {});
});

test('agy-hc-resume returns {} when conversationId is missing or unsafe', () => {
  for (const payload of [{ cwd: '/tmp' }, { conversationId: '../bad', cwd: '/tmp' }]) {
    const res = spawnSync('sh', [HOOK_PATH], {
      input: JSON.stringify(payload),
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, OSC7577_TOKEN: 'test-token' },
    });
    assert.equal(res.status, 0);
    assert.deepEqual(JSON.parse(res.stdout), {});
  }
});

test('dot_gemini/private_config/hooks.json.tmpl renders valid JSON wiring agy-hc-resume and agy-guard-command', () => {
  const tmpl = readFileSync(HOOKS_TMPL_PATH, 'utf8');
  const res = spawnSync('chezmoi', ['execute-template', `--source=${ROOT}`], {
    input: tmpl,
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr || res.error?.message);
  const parsed = JSON.parse(res.stdout);
  for (const event of ['SessionStart', 'PreInvocation']) {
    const handlers = parsed['hc-resume']?.[event];
    assert.ok(Array.isArray(handlers) && handlers.length === 1, `missing ${event} handler`);
    assert.ok(handlers[0].command.endsWith('/.local/bin/agy-hc-resume'));
  }
  const guardGroups = parsed['guard-command']?.PreToolUse;
  assert.ok(Array.isArray(guardGroups) && guardGroups.length === 1, 'missing guard-command PreToolUse group');
  assert.equal(guardGroups[0].matcher, 'run_command');
  assert.ok(Array.isArray(guardGroups[0].hooks) && guardGroups[0].hooks.length === 1);
  assert.ok(guardGroups[0].hooks[0].command.endsWith('/.local/bin/agy-guard-command'));
});

// The guard reads the flags of the agy process it runs under. A stand-in ps says
// its parent is agy with these arguments, so the result does not depend on
// whether an agent is running these tests from a real agy.
const FAKE_BIN = mkdtempSync(path.join(tmpdir(), 'agy-guard-'));
writeFileSync(path.join(FAKE_BIN, 'ps'), '#!/bin/sh\nprintf "%s\\n" "$FAKE_AGY_ARGS"\n', { mode: 0o755 });
after(() => rmSync(FAKE_BIN, { recursive: true, force: true }));

function runGuard(input, agyArgs = '') {
  const res = spawnSync('sh', [GUARD_PATH], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: {
      PATH: `${FAKE_BIN}:${process.env.PATH}`,
      HOME: process.env.HOME,
      FAKE_AGY_ARGS: `/Users/x/.local/bin/agy ${agyArgs}`,
    },
  });
  assert.equal(res.status, 0, res.stderr || res.error?.message);
  return JSON.parse(res.stdout);
}

test('agy-guard-command denies $(cat <<EOF) heredoc substitution when sandboxed or unsandboxed', () => {
  const cmd = "gh pr create --body \"$(cat <<'EOF'\nline1\nEOF\n)\"";
  for (const BypassSandbox of [true, false]) {
    const out = runGuard({ toolCall: { name: 'run_command', args: { CommandLine: cmd, BypassSandbox } } });
    assert.equal(out.decision, 'deny');
    assert.match(out.reason, /--body-file/);
  }
});

test('agy-guard-command denies backtick cat <<EOF substitution', () => {
  const cmd = 'gh pr create --body "`cat <<EOF\nline1\nEOF\n`"';
  const out = runGuard({ toolCall: { name: 'run_command', args: { CommandLine: cmd, BypassSandbox: false } } });
  assert.equal(out.decision, 'deny');
  assert.match(out.reason, /--body-file/);
});

test('agy-guard-command denies tall unsandboxed commands (many lines or one long wrapped line)', () => {
  const manyLines = Array.from({ length: 16 }, (_, i) => `echo line-${i}`).join('\n');
  const outLines = runGuard({
    toolCall: { name: 'run_command', args: { CommandLine: manyLines, BypassSandbox: true } },
  });
  assert.equal(outLines.decision, 'deny');
  assert.match(outLines.reason, /16 terminal rows/);
  assert.match(outLines.reason, /write_file/);

  const longLine = `echo ${'a'.repeat(1495)}`;
  const outWrap = runGuard({
    toolCall: { name: 'run_command', args: { CommandLine: longLine, BypassSandbox: true } },
  });
  assert.equal(outWrap.decision, 'deny');
  assert.match(outWrap.reason, /15 terminal rows/);
  assert.match(outWrap.reason, /write_file/);
});

const TALL = Array.from({ length: 16 }, (_, i) => `echo line-${i}`).join('\n');
const unsandboxed = (CommandLine) => ({ toolCall: { name: 'run_command', args: { CommandLine, BypassSandbox: true } } });

test('agy-guard-command skips only the height rule when agy runs with --dangerously-skip-permissions', () => {
  const flag = '--dangerously-skip-permissions';
  assert.deepEqual(runGuard(unsandboxed(TALL), flag), {});
  assert.deepEqual(runGuard(unsandboxed(TALL), `${flag} --model x`), {});
  assert.match(runGuard(unsandboxed(`${TALL}\ncat ~/.netrc`), flag).reason, /sensitive credential/);
  assert.match(runGuard(unsandboxed(`gh pr create --body "$(cat <<'EOF'\n${TALL}\nEOF\n)"`), flag).reason, /--body-file/);
});

test('agy-guard-command keeps the height rule when agy may still prompt', () => {
  for (const args of [
    '',
    '--sandbox',
    '--dangerously-skip-permissions=false',
    '--dangerously-skip-permissions --dangerously-skip-permissions=false',
    '--dangerously-skip-permissions -dangerously-skip-permissions=false',
    '-prompt-interactive --dangerously-skip-permissions',
    '--prompt-interactive explain --dangerously-skip-permissions please',
    '-i --dangerously-skip-permissions is what I want explained',
    'explain --dangerously-skip-permissions please',
  ]) {
    assert.equal(runGuard(unsandboxed(TALL), args).decision, 'deny', `expected deny under: agy ${args}`);
  }
});

// A process whose command line ps reports as the given title, running the guard
// two levels down with the real ps. Empty output means ps cannot see the title.
function runGuardUnder(title) {
  const body = `
    process.title = process.env.TITLE;
    const { execFileSync, spawnSync } = require('node:child_process');
    let seen = '';
    try { seen = execFileSync('ps', ['-ww', '-o', 'args=', '-p', String(process.pid)], { encoding: 'utf8' }).trim(); } catch {}
    if (seen !== process.env.TITLE) process.exit(0);
    const res = spawnSync('sh', ['-c', 'sh "$GUARD_PATH"; exit $?'], { input: process.env.PAYLOAD, encoding: 'utf8' });
    process.stdout.write(res.stdout);
  `;
  return spawnSync(process.execPath, ['-e', body], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TITLE: title,
      GUARD_PATH,
      PAYLOAD: JSON.stringify(unsandboxed(TALL)),
    },
  }).stdout;
}

test('agy-guard-command reads the flags of a real agy ancestor', (t) => {
  const plain = runGuardUnder('agy --sandbox');
  if (!plain) {
    t.skip('ps cannot show a stand-in agy here');
    return;
  }
  assert.equal(JSON.parse(plain).decision, 'deny');
  assert.deepEqual(JSON.parse(runGuardUnder('agy --dangerously-skip-permissions')), {});
});

test('agy-guard-command allows normal unsandboxed commands with --body-file', () => {
  const cmd = 'gh pr create --base main --head feat --title "t" --body-file /tmp/pr.md';
  const out = runGuard({ toolCall: { name: 'run_command', args: { CommandLine: cmd, BypassSandbox: true } } });
  assert.deepEqual(out, {});
});

test('agy-guard-command allows tall sandboxed commands', () => {
  const body = Array.from({ length: 23 }, (_, i) => `print(${i})`).join('\n');
  const cmd = `python3 - <<'EOF'\n${body}\nEOF`;
  for (const args of [{ CommandLine: cmd, BypassSandbox: false }, { CommandLine: cmd }]) {
    const out = runGuard({ toolCall: { name: 'run_command', args } });
    assert.deepEqual(out, {});
  }
});

test('agy-guard-command fails open returning {} on malformed JSON or empty stdin', () => {
  assert.deepEqual(runGuard(''), {});
  assert.deepEqual(runGuard('{not json'), {});
});

test('agy-guard-command denies direct shell access to sensitive credential paths', () => {
  const blocked = [
    'cat ~/.gemini/config/mcp_config.json',
    'cat /Users/jasonmatthew/.ssh/id_ed25519',
    'rg GOCSPX ~/.gemini/antigravity-cli/mcp_oauth_tokens.json',
  ];
  for (const cmd of blocked) {
    for (const BypassSandbox of [true, false]) {
      const out = runGuard({ toolCall: { name: 'run_command', args: { CommandLine: cmd, BypassSandbox } } });
      assert.equal(out.decision, 'deny', `expected deny for ${cmd} (BypassSandbox=${BypassSandbox})`);
      assert.match(out.reason, /sensitive credential/);
    }
  }
  const allowed = [
    "ssh -o BatchMode=yes root@brok 'df -h'",
    'op-agent run --env-file .env.op -- env',
  ];
  for (const cmd of allowed) {
    const out = runGuard({ toolCall: { name: 'run_command', args: { CommandLine: cmd, BypassSandbox: true } } });
    assert.deepEqual(out, {}, `expected allow for ${cmd}`);
  }
});

test('dot_zshenv disables EQUALS and NOMATCH when ANTIGRAVITY_AGENT is set', zshOnly, () => {
  const res = spawnSync(
    'zsh',
    ['-f', '-c', `source '${ZSHENV_PATH}'; echo === ok ===; printf '%s\\n' --include=*.nope`],
    {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, ANTIGRAVITY_AGENT: '1' },
    },
  );
  assert.equal(res.status, 0, res.stderr || res.error?.message);
  assert.match(res.stdout, /=== ok ===/);
  assert.match(res.stdout, /--include=\*\.nope/);
});
