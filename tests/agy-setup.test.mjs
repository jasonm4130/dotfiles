import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const HOOK_PATH = path.join(ROOT, 'dot_local', 'bin', 'executable_agy-hc-resume');
const HOOKS_TMPL_PATH = path.join(ROOT, 'dot_gemini', 'config', 'hooks.json.tmpl');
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

test('dot_gemini/config/hooks.json.tmpl renders valid JSON wiring agy-hc-resume', () => {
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
