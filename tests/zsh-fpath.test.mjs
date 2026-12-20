import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const ZPROFILE_PATH = path.join(ROOT, 'dot_zprofile');
const ZSHENV_PATH = path.join(ROOT, 'dot_zshenv');

const zshProbe = spawnSync('zsh', ['-f', '-c', 'printf "%s" "$ZSH_VERSION"'], { encoding: 'utf8' });
const hasZsh = zshProbe.status === 0;
const zshVersion = hasZsh ? zshProbe.stdout.trim() : '';
const zshOnly = hasZsh ? {} : { skip: 'zsh is not installed on this machine' };

const hasFunctionsDir =
  hasZsh &&
  (existsSync(`/opt/homebrew/Cellar/zsh/${zshVersion}/share/zsh/functions`) ||
    existsSync(`/usr/share/zsh/${zshVersion}/functions`));
const functionsDirOnly = hasFunctionsDir
  ? {}
  : { skip: `no standard zsh functions dir found for zsh ${zshVersion || 'unknown'}` };

const POISONED_FPATH = '/opt/homebrew/Cellar/zsh/0.0.0-nonexistent/share/zsh/functions';

test('dot_zprofile does not export FPATH', () => {
  const zprofile = readFileSync(ZPROFILE_PATH, 'utf8');
  assert.doesNotMatch(zprofile, /^\s*export\s+.*\bFPATH\b/m);
});

test('dot_zshenv unexports inherited FPATH', zshOnly, () => {
  const res = spawnSync('zsh', ['-f', '-c', `source '${ZSHENV_PATH}'; env`], {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, FPATH: POISONED_FPATH },
  });
  assert.equal(res.status, 0, res.stderr || res.error?.message);
  assert.doesNotMatch(res.stdout, /^FPATH=/m);
});

test('dot_zshenv recovers autoloadable zsh functions from stale inherited FPATH', functionsDirOnly, () => {
  const res = spawnSync(
    'zsh',
    ['-f', '-c', `source '${ZSHENV_PATH}'; autoload -Uz compinit add-zsh-hook is-at-least colors`],
    {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME, FPATH: POISONED_FPATH },
    },
  );
  assert.equal(res.status, 0, res.stderr || res.error?.message);
  assert.equal(res.stderr, '');
});
