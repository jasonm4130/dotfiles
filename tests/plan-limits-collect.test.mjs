/**
 * Guards plan-limits-collect and its LaunchAgent. `agy` and `grok-usage` are stubs that
 * print made-up numbers, so no plan is ever read.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(repoRoot, 'dot_local/bin/executable_plan-limits-collect');

const AGY = {
  account: 'MADEUP-account',
  command: { data: { groups: [
    { name: 'Gemini Models', buckets: [
      { window: 'weekly', remaining_fraction: 0.75, reset_time: '2030-01-05T00:00:00Z' },
      { window: '5h', remaining_fraction: 0.5, reset_time: '2030-01-01T05:00:00Z' },
    ] },
    { name: 'Claude and GPT models', buckets: [{ window: 'weekly', remaining_fraction: 1 }] },
    { name: 'Something new', buckets: [{ window: 'weekly', remaining_fraction: 0 }] },
  ] } },
};
const GROK = { observedAt: '2001-01-01T00:00:00.000Z', plan: 'SuperGrok Heavy', windows: [
  { window: 'weekly', usedPercent: 50, remainingPercent: 50, resetsAt: '2001-01-08T00:00:00.000Z' },
] };

function sandbox(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'plan-limits-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  mkdirSync(bin);
  const dir = path.join(root, 'out');
  const calls = path.join(root, 'calls');
  writeFileSync(calls, '');
  const stub = (name, output, status = 0) => {
    const file = path.join(root, `${name}.out`);
    writeFileSync(file, typeof output === 'string' ? output : JSON.stringify(output));
    writeFileSync(path.join(bin, name),
      `#!/bin/sh\necho ${name} >> '${calls}'\ncat '${file}'\necho MADEUP-stderr >&2\nexit ${status}\n`, { mode: 0o755 });
  };
  stub('agy', AGY);
  stub('grok-usage', GROK);
  // The stubs come first and ~/.local/bin is absent, so the real CLIs cannot be reached.
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8', env: { PATH: `${bin}:/bin:/usr/bin`, HOME: root, PLAN_LIMITS_DIR: dir },
  });
  const read = (name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
  const called = () => readFileSync(calls, 'utf8').split('\n').filter(Boolean);
  return { root, dir, stub, run, read, called };
}

test('writes each provider with only the listed fields, 0600', (t) => {
  const s = sandbox(t);
  const result = s.run('--google', '--grok');
  assert.equal(result.status, 0, result.stderr);
  const google = s.read('google.json');
  assert.deepEqual(Object.keys(google), ['provider', 'observed_at', 'plan', 'windows']);
  const other = 'Other models in Antigravity (Claude and GPT)';
  assert.deepEqual(google.windows, [
    { limit_id: 'gemini', limit_name: 'Gemini Models', window: 'seven_day', used_percent: 25, resets_at: '2030-01-05T00:00:00.000Z' },
    { limit_id: 'gemini', limit_name: 'Gemini Models', window: 'five_hour', used_percent: 50, resets_at: '2030-01-01T05:00:00.000Z' },
    { limit_id: 'claude-gpt', limit_name: other, window: 'seven_day', used_percent: 0, resets_at: null },
  ]);
  assert.deepEqual(s.read('grok.json'), { provider: 'grok', observed_at: GROK.observedAt, plan: 'SuperGrok Heavy', windows: [
    { limit_id: null, limit_name: null, window: 'seven_day', used_percent: 50, resets_at: '2001-01-08T00:00:00.000Z' },
  ] });
  assert.equal(statSync(path.join(s.dir, 'google.json')).mode & 0o777, 0o600);
  assert.equal(statSync(s.dir).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(s.dir).sort(), ['.grok-attempt', 'google.json', 'grok.json']);
});

test('a failure leaves the last file, exits non-zero and logs none of the output', (t) => {
  const s = sandbox(t);
  assert.equal(s.run('--google').status, 0);
  const before = readFileSync(path.join(s.dir, 'google.json'), 'utf8');
  const bad = [
    [AGY, 3],
    ['{"half":', 0],
    [{ command: { data: { groups: [] } } }, 0],
    [{ command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ window: '5h' }] }] } } }, 0],
  ];
  for (const [output, status] of bad) {
    s.stub('agy', output, status);
    const result = s.run('--google', '--grok');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /plan-limits-collect: google: /);
    assert.ok(!result.stderr.includes('MADEUP'), result.stderr);
    assert.equal(readFileSync(path.join(s.dir, 'google.json'), 'utf8'), before);
  }
  assert.equal(s.read('grok.json').provider, 'grok', 'one provider failing does not stop the other');
  assert.deepEqual(readdirSync(s.dir).filter((name) => name.endsWith('.tmp')), []);
});

test('Grok is read at most hourly, failures included, and each switch stands alone', (t) => {
  const s = sandbox(t);
  s.stub('grok-usage', '', 1);
  assert.equal(s.run('--grok').status, 1);
  assert.equal(s.run('--grok').status, 0, 'not due, so not called');
  assert.deepEqual(s.called(), ['grok-usage']);
  const anHourAgo = new Date(Date.now() - 61 * 60 * 1000);
  utimesSync(path.join(s.dir, '.grok-attempt'), anHourAgo, anHourAgo);
  s.stub('grok-usage', GROK);
  assert.equal(s.run('--grok').status, 0);
  assert.equal(s.run('--google').status, 0);
  assert.equal(s.run().status, 0);
  assert.deepEqual(s.called(), ['grok-usage', 'grok-usage', 'agy']);
});

test('over the limit is recorded, and a long log is emptied', (t) => {
  const s = sandbox(t);
  s.stub('grok-usage', { ...GROK, windows: [{ ...GROK.windows[0], usedPercent: 130 }] });
  const logs = path.join(s.root, 'Library/Logs');
  mkdirSync(logs, { recursive: true });
  const log = path.join(logs, 'plan-limits.log');
  writeFileSync(log, 'x'.repeat(300 * 1024));
  assert.equal(s.run('--grok').status, 0);
  assert.equal(s.read('grok.json').windows[0].used_percent, 130);
  assert.equal(statSync(log).size, 0);
});

/** Renders a template with only the named CLIs (stubs) on PATH besides chezmoi. */
function render(t, file, { clis = ['agy', 'grok'], planLimits } = {}) {
  const home = sandbox(t).root;
  const bin = path.join(home, 'clis');
  mkdirSync(bin);
  for (const cli of clis) writeFileSync(path.join(bin, cli), '#!/bin/sh\n', { mode: 0o755 });
  const chezmoi = execFileSync('/bin/sh', ['-c', 'command -v chezmoi'], { encoding: 'utf8' }).trim();
  return execFileSync(chezmoi, ['execute-template', '--source', repoRoot,
    ...(planLimits ? ['--override-data', JSON.stringify({ planLimits })] : [])], {
    input: readFileSync(path.join(repoRoot, file), 'utf8'), encoding: 'utf8',
    env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` },
  });
}

const PLIST = 'private_Library/private_LaunchAgents/dev.jasonmatthew.plan-limits.plist.tmpl';
const LOADER = 'run_onchange_after_30-launchd-plan-limits.sh.tmpl';
const IGNORED = /^Library\/LaunchAgents\/dev\.jasonmatthew\.plan-limits\.plist$/m;

test('the job is installed only for providers switched on with their CLI present', (t) => {
  const both = render(t, PLIST);
  assert.match(both, /<string>--google<\/string>\s*<string>--grok<\/string>/);
  assert.match(both, /<integer>900<\/integer>/);
  for (const options of [{ planLimits: { grok: false } }, { clis: ['agy'] }]) {
    const plist = render(t, PLIST, options);
    assert.ok(plist.includes('--google') && !plist.includes('--grok'));
    assert.doesNotMatch(render(t, '.chezmoiignore', options), IGNORED);
  }
  assert.match(render(t, LOADER), /launchctl load -w/);
  for (const options of [{ planLimits: { google: false, grok: false } }, { clis: [] }]) {
    assert.match(render(t, '.chezmoiignore', options), IGNORED);
    const loader = render(t, LOADER, options);
    assert.ok(loader.includes('rm -f "$PLIST"') && !loader.includes('load -w "$PLIST"\necho'), loader);
  }
});

test('the shipper reads the folder the collector writes', (t) => {
  const config = JSON.parse(render(t, 'dot_config/private_ships-log/shipper.json.tmpl'));
  assert.equal(config.plan_limits_dir, '~/.local/state/ships-log/plan-limits');
});
