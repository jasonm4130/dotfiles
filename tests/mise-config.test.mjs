import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = path.join(ROOT, 'dot_config', 'mise', 'config.toml');

// Agents call these from any directory, so the global config must pin them.
const CLUSTER_CLIS = [
  { tool: 'kubectl', argv: ['kubectl', 'version', '--client'] },
  { tool: 'flux2', argv: ['flux', '--version'] },
];

// A MISE_<TOOL>_VERSION inherited from the caller would override the pin under test.
// Auto-install is off so that a test run never downloads the other pinned tools.
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^MISE_.*_VERSION$/.test(name)),
  ),
  MISE_AUTO_INSTALL: 'false',
  MISE_EXEC_AUTO_INSTALL: 'false',
};

function pinOf(tool) {
  const tools = readFileSync(CONFIG, 'utf8').split(/^\[tools\]$/m)[1].split(/^\[/m)[0];
  return tools.match(new RegExp(`^"?${tool}"?\\s*=\\s*"([^"]+)"`, 'm'))?.[1];
}

for (const { tool, argv } of CLUSTER_CLIS) {
  test(`mise config pins ${tool} to an exact version`, () => {
    assert.match(pinOf(tool) ?? 'no pin', /^\d+\.\d+\.\d+$/);
  });

  test(`mise runs the pinned ${argv[0]} outside any repo`, (t) => {
    const version = pinOf(tool);
    if (spawnSync('mise', ['where', `${tool}@${version}`], { env }).status !== 0) {
      t.skip(`${tool}@${version} is not installed here`);
      return;
    }
    const cwd = mkdtempSync(path.join(tmpdir(), 'mise-config-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const res = spawnSync('mise', ['exec', '--', ...argv], {
      cwd,
      encoding: 'utf8',
      env: { ...env, MISE_GLOBAL_CONFIG_FILE: CONFIG, MISE_TRUSTED_CONFIG_PATHS: CONFIG },
    });
    assert.equal(res.status, 0, res.stderr || res.error?.message);
    assert.ok(res.stdout.includes(version), res.stdout);
  });
}
