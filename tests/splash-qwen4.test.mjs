/**
 * Guards the local Splash Qwen4 LaunchAgent template, .chezmoiignore gate,
 * launchd reload script, and `ask-local` CLI helper. Everything runs against
 * isolated temp directories, stub binaries, and a local mock HTTP server.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASK_LOCAL = path.join(repoRoot, 'dot_local/bin/executable_ask-local');
const PLIST_TMPL = 'private_Library/private_LaunchAgents/dev.jasonmatthew.splash-qwen4.plist.tmpl';
const SCRIPT_TMPL = 'run_onchange_after_28-launchd-splash-qwen4.sh.tmpl';
const IGNORED_PLIST = 'Library/LaunchAgents/dev.jasonmatthew.splash-qwen4.plist';

function sandbox(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'splash-qwen4-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const CHEZMOI = execFileSync('which', ['chezmoi'], { encoding: 'utf8' }).trim();

function render(home, file, extraPath) {
  const env = { ...process.env, HOME: home };
  if (extraPath !== undefined) env.PATH = extraPath;
  return execFileSync(CHEZMOI, ['execute-template', '--source', repoRoot], {
    input: readFileSync(path.join(repoRoot, file), 'utf8'),
    encoding: 'utf8',
    env,
  });
}

function makeStub(dir, name, content) {
  const p = path.join(dir, name);
  writeFileSync(p, content, { mode: 0o755 });
  chmodSync(p, 0o755);
  return p;
}

test('LaunchAgent plist renders expected Splash flags and passes plutil lint', (t) => {
  const home = sandbox(t);
  const binDir = path.join(home, 'bin');
  mkdirSync(binDir);
  const splashBin = makeStub(binDir, 'splash', '#!/bin/sh\nexit 0\n');
  const plist = render(home, PLIST_TMPL, `${binDir}:/usr/bin:/bin`);

  assert.ok(plist.includes('<string>dev.jasonmatthew.splash-qwen4</string>'));
  assert.ok(plist.includes(`<string>${splashBin}</string>`));
  assert.ok(plist.includes('<string>serve</string>'));
  assert.ok(plist.includes('<string>unsloth/Qwen4-35B-A3B-GGUF:UD-Q6_K_XL</string>'));
  assert.ok(plist.includes('<string>--ple-memory</string>'));
  assert.ok(plist.includes('<string>off</string>'));
  assert.ok(plist.includes('<string>--kv-format</string>'));
  assert.ok(plist.includes('<string>nvfp4</string>'));
  assert.ok(plist.includes('<string>--persistent-cache</string>'));
  assert.ok(plist.includes('<string>127.0.0.1</string>'));
  assert.ok(plist.includes('<string>8000</string>'));
  assert.ok(plist.includes(`<string>${home}/Library/Logs/splash-qwen4.log</string>`));
  assert.equal(plist.includes('<string>Background</string>'), false);
  assert.equal(plist.includes('<key>LowPriorityIO</key>'), false);

  if (process.platform === 'darwin') {
    const file = path.join(home, 'splash.plist');
    writeFileSync(file, plist);
    execFileSync('plutil', ['-lint', file]);
  }

  // Fallback path when splash is not on PATH (e.g. Ubuntu CI render job).
  const fallback = render(home, PLIST_TMPL, '/nonexistent');
  assert.ok(fallback.includes('<string>/opt/homebrew/bin/splash</string>'));
});

test('.chezmoiignore holds the Splash plist back until splash is on PATH', (t) => {
  const home = sandbox(t);
  const emptyBin = path.join(home, 'empty-bin');
  mkdirSync(emptyBin);
  const ignoredWithout = render(home, '.chezmoiignore', emptyBin).split('\n').includes(IGNORED_PLIST);
  assert.equal(ignoredWithout, true);

  const binDir = path.join(home, 'bin');
  mkdirSync(binDir);
  makeStub(binDir, 'splash', '#!/bin/sh\nexit 0\n');
  const ignoredWith = render(home, '.chezmoiignore', binDir).split('\n').includes(IGNORED_PLIST);
  assert.equal(ignoredWith, false);
});

test('LaunchAgent run script skips cleanly when splash is absent', (t) => {
  const home = sandbox(t);
  const emptyBin = path.join(home, 'empty-bin');
  mkdirSync(emptyBin);
  const script = render(home, SCRIPT_TMPL, emptyBin);
  assert.match(script, /binary=absent/);
  const result = spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, PATH: `${emptyBin}:/usr/bin:/bin` },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /splash-qwen4 not loaded: splash is not on PATH/);
});

test('LaunchAgent run script unloads and loads plist when splash and plist exist', (t) => {
  const home = sandbox(t);
  const binDir = path.join(home, 'bin');
  mkdirSync(binDir);
  makeStub(binDir, 'splash', '#!/bin/sh\nexit 0\n');
  const calls = path.join(home, 'launchctl-calls');
  makeStub(binDir, 'launchctl', `#!/bin/sh\necho "$*" >> ${JSON.stringify(calls)}\n`);
  const agents = path.join(home, 'Library/LaunchAgents');
  mkdirSync(agents, { recursive: true });
  const plist = path.join(agents, 'dev.jasonmatthew.splash-qwen4.plist');
  writeFileSync(plist, '<plist/>');

  const script = render(home, SCRIPT_TMPL, `${binDir}:/usr/bin:/bin`);
  assert.match(script, /binary=present/);
  const result = spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, PATH: `${binDir}:/usr/bin:/bin` },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /splash-qwen4 agent loaded/);
  assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), [
    `unload ${plist}`,
    `load -w ${plist}`,
  ]);
});

function runAsync(cmd, args, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    if (input) child.stdin.write(input);
    child.stdin.end();
  });
}

test('ask-local sends Qwen4 sampling defaults, combines stdin + prompt, and streams SSE', async (t) => {
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      requests.push({ url: req.url, body });
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (body.reasoning_effort !== 'off') {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'hmm' } }] })}\n\n`);
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hello ' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'world' } }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { content: 'Full reply', reasoning_content: 'thought' } }],
        }));
      }
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // 1. Default (non-thinking) with stdin + prompt args.
  const r1 = await runAsync('python3', [ASK_LOCAL, '--url', baseUrl, 'Explain this'], 'def f(): pass\n');
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r1.stdout, 'Hello world\n');
  assert.equal(requests[0].url, '/v1/chat/completions');
  assert.equal(requests[0].body.reasoning_effort, 'off');
  assert.equal(requests[0].body.temperature, 0.7);
  assert.equal(requests[0].body.top_p, 0.8);
  assert.equal(requests[0].body.top_k, 20);
  assert.equal(requests[0].body.presence_penalty, 1.5);
  assert.equal(requests[0].body.stream, true);
  assert.equal(requests[0].body.messages[0].content, 'Explain this\n\ndef f(): pass');

  // 2. Thinking mode (-t) with --show-thinking.
  const r2 = await runAsync('python3', [ASK_LOCAL, '--url', baseUrl, '-t', '--show-thinking', 'Solve']);
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(r2.stdout, 'Hello world\n');
  assert.equal(r2.stderr, 'hmm\n');
  assert.equal(requests[1].body.reasoning_effort, 'high');
  assert.equal(requests[1].body.temperature, 1.0);
  assert.equal(requests[1].body.top_p, 0.95);
  assert.equal(requests[1].body.presence_penalty, 0.0);

  // 3. --no-stream with explicit --effort xhigh and --system.
  const r3 = await runAsync('python3', [ASK_LOCAL, '--url', baseUrl, '--no-stream', '--effort', 'xhigh', '-s', 'Be brief', 'Hi']);
  assert.equal(r3.status, 0, r3.stderr);
  assert.equal(r3.stdout, 'Full reply\n');
  assert.equal(requests[2].body.stream, false);
  assert.equal(requests[2].body.reasoning_effort, 'xhigh');
  assert.deepEqual(requests[2].body.messages, [
    { role: 'system', content: 'Be brief' },
    { role: 'user', content: 'Hi' },
  ]);
});

test('ask-local fails cleanly with actionable stderr when server is unreachable', async (t) => {
  // Reserve and immediately release an ephemeral port so nothing listens on it.
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));

  const res = spawnSync('python3', [ASK_LOCAL, '--url', `http://127.0.0.1:${port}`, 'hello'], {
    input: '',
    encoding: 'utf8',
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /splash-qwen4\.log/);
  assert.match(res.stderr, /launchctl list \| grep splash-qwen4/);
});
