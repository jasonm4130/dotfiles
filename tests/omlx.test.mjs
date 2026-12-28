/**
 * Guards the local oMLX LaunchAgent template, .chezmoiignore/.chezmoiremove
 * gates, omlx CLI wrapper, omlx-bootstrap-config idempotency, launchd reload
 * script, and updated `ask-local` CLI helper. Runs against isolated temp dirs,
 * stub binaries, and a local mock HTTP server.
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
const OMLX_WRAPPER = path.join(repoRoot, 'dot_local/bin/executable_omlx');
const OMLX_BOOTSTRAP = path.join(repoRoot, 'dot_local/bin/executable_omlx-bootstrap-config');
const ASK_LOCAL = path.join(repoRoot, 'dot_local/bin/executable_ask-local');
const PLIST_TMPL = 'private_Library/private_LaunchAgents/dev.jasonmatthew.omlx.plist.tmpl';
const SCRIPT_TMPL = 'run_onchange_after_28-launchd-omlx.sh.tmpl';
const IGNORED_PLIST = 'Library/LaunchAgents/dev.jasonmatthew.omlx.plist';

const CHEZMOI = execFileSync('which', ['chezmoi'], { encoding: 'utf8' }).trim();

function sandbox(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'omlx-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function render(home, file, extraEnv = {}) {
  const env = { ...process.env, HOME: home, ...extraEnv };
  if (!('OMLX_CLI' in extraEnv)) delete env.OMLX_CLI;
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

test('LaunchAgent plist renders expected oMLX flags and passes plutil lint', (t) => {
  const home = sandbox(t);
  const binDir = path.join(home, 'bin');
  mkdirSync(binDir);
  const omlxBin = makeStub(binDir, 'omlx-cli', '#!/bin/sh\nexit 0\n');
  const plist = render(home, PLIST_TMPL, { OMLX_CLI: omlxBin });

  assert.ok(plist.includes('<string>dev.jasonmatthew.omlx</string>'));
  assert.ok(plist.includes(`<string>${omlxBin}</string>`));
  assert.ok(plist.includes('<string>serve</string>'));
  assert.ok(plist.includes(`<string>${home}/.omlx</string>`));
  assert.ok(plist.includes(`<string>${home}/.omlx/models</string>`));
  assert.ok(plist.includes('<string>--hf-cache</string>'));
  assert.ok(plist.includes('<string>--memory-guard</string>'));
  assert.ok(plist.includes('<string>balanced</string>'));
  assert.ok(plist.includes('<string>127.0.0.1</string>'));
  assert.ok(plist.includes('<string>8000</string>'));
  assert.ok(plist.includes(`<string>${home}/Library/Logs/omlx.log</string>`));
  assert.equal(plist.includes('<string>--headless</string>'), false);

  if (process.platform === 'darwin') {
    const file = path.join(home, 'omlx.plist');
    writeFileSync(file, plist);
    execFileSync('plutil', ['-lint', file]);
  }

  const fallback = render(home, PLIST_TMPL, {});
  assert.ok(fallback.includes('<string>/Applications/oMLX.app/Contents/MacOS/omlx-cli</string>'));
});

test('.chezmoiignore holds the oMLX plist back until omlx-cli exists', (t) => {
  const home = sandbox(t);
  const missing = path.join(home, 'missing-omlx-cli');
  const ignoredWithout = render(home, '.chezmoiignore', { OMLX_CLI: missing })
    .split('\n')
    .includes(IGNORED_PLIST);
  assert.equal(ignoredWithout, true);

  const binDir = path.join(home, 'bin');
  mkdirSync(binDir);
  const omlxBin = makeStub(binDir, 'omlx-cli', '#!/bin/sh\nexit 0\n');
  const ignoredWith = render(home, '.chezmoiignore', { OMLX_CLI: omlxBin })
    .split('\n')
    .includes(IGNORED_PLIST);
  assert.equal(ignoredWith, false);
});

test('omlx wrapper forwards args and fails clearly when oMLX.app is missing', (t) => {
  const home = sandbox(t);
  const missing = path.join(home, 'missing-omlx-cli');
  const resMissing = spawnSync('sh', [OMLX_WRAPPER, 'launch', 'list'], {
    encoding: 'utf8',
    env: { ...process.env, OMLX_CLI: missing },
  });
  assert.equal(resMissing.status, 127);
  assert.match(resMissing.stderr, /brew install --cask omlx/);

  const binDir = path.join(home, 'bin');
  mkdirSync(binDir);
  const omlxBin = makeStub(binDir, 'omlx-cli', '#!/bin/sh\nprintf "%s\\n" "$*"\n');
  const resOk = spawnSync('sh', [OMLX_WRAPPER, 'launch', 'claude', '--model', 'qwen4'], {
    encoding: 'utf8',
    env: { ...process.env, OMLX_CLI: omlxBin },
  });
  assert.equal(resOk.status, 0, resOk.stderr);
  assert.equal(resOk.stdout.trim(), 'launch claude --model qwen4');
});

test('omlx-bootstrap-config creates defaults and preserves existing keys on re-run', (t) => {
  const home = sandbox(t);
  const basePath = path.join(home, '.omlx');

  // Fresh seed.
  const r1 = spawnSync('python3', [OMLX_BOOTSTRAP, '--base-path', basePath], {
    encoding: 'utf8',
  });
  assert.equal(r1.status, 0, r1.stderr);

  const settings = JSON.parse(readFileSync(path.join(basePath, 'settings.json'), 'utf8'));
  assert.equal(settings.server.host, '127.0.0.1');
  assert.equal(settings.server.port, 8000);
  assert.equal(settings.model.model_dir, path.join(basePath, 'models'));
  assert.deepEqual(settings.model.model_dirs, [path.join(basePath, 'models')]);
  assert.equal(settings.model.hide_helper_models, true);
  assert.equal(settings.memory.memory_guard_tier, 'balanced');
  assert.equal(settings.huggingface.hf_cache_enabled, true);
  assert.equal(settings.sampling.max_context_window, 131072);
  assert.equal(settings.idle_timeout.idle_timeout_seconds, 600);
  assert.equal(settings.auth.skip_api_key_verification, true);
  assert.equal(settings.auth.allow_unauthenticated_inference, true);
  assert.equal('api_key' in settings.auth, false);
  assert.equal(settings.integrations.splash_kv_format, 'int8');
  assert.equal(settings.integrations.splash_activations, 'bf16');
  assert.equal(settings.integrations.splash_ane_prefill, true);

  const models = JSON.parse(readFileSync(path.join(basePath, 'model_settings.json'), 'utf8'));
  assert.equal(models.version, 4);
  assert.equal(models.models['Qwen4-35B-A3B-UD-Q6_K_XL'].external_engine, 'splash');
  assert.equal(models.models['Qwen4-35B-A3B-UD-Q6_K_XL'].is_default, true);
  assert.equal('mlx-community--Qwen4-35B-A3B-oQ6e-mtp' in models.models, false);
  const nemochonk = models.models['mlx-community--NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp'];
  assert.equal(nemochonk.mtp_enabled, true);
  assert.equal(nemochonk.max_context_window, 262144);
  assert.equal(nemochonk.temperature, 1.0);
  assert.equal(nemochonk.top_p, 1.0);
  assert.equal(nemochonk.top_k, 0);
  assert.equal(nemochonk.min_p, 0.005);
  assert.equal(nemochonk.presence_penalty, 0.0);
  assert.equal(nemochonk.repetition_penalty, 1.0);
  assert.equal(nemochonk.thinking_budget_enabled, true);
  assert.equal(nemochonk.thinking_budget_tokens, 4096);
  assert.equal(models.models['incoai--Qwen4-35B-A3B-DFlash2'].is_hidden, true);
  assert.equal(models.models['incoai--Qwen3.8-Flash-Next-DFlash2'].is_hidden, true);

  // Add user-owned state and confirm re-run preserves it.
  settings.auth.secret_key = 'keep-this-secret';
  settings.auth.sub_keys = [{ name: 'local' }];
  settings.server.server_aliases = ['localhost', 'custom.local'];
  settings.custom_section = { keep: true };
  writeFileSync(path.join(basePath, 'settings.json'), JSON.stringify(settings, null, 2));

  models.models['custom-model'] = { temperature: 0.3, is_pinned: true };
  models.models['Qwen4-35B-A3B-UD-Q6_K_XL'].temperature = 0.9;
  writeFileSync(path.join(basePath, 'model_settings.json'), JSON.stringify(models, null, 2));

  const r2 = spawnSync('python3', [OMLX_BOOTSTRAP, '--base-path', basePath], {
    encoding: 'utf8',
  });
  assert.equal(r2.status, 0, r2.stderr);

  const settings2 = JSON.parse(readFileSync(path.join(basePath, 'settings.json'), 'utf8'));
  assert.equal(settings2.auth.secret_key, 'keep-this-secret');
  assert.deepEqual(settings2.auth.sub_keys, [{ name: 'local' }]);
  assert.deepEqual(settings2.server.server_aliases, ['localhost', 'custom.local']);
  assert.deepEqual(settings2.custom_section, { keep: true });

  const models2 = JSON.parse(readFileSync(path.join(basePath, 'model_settings.json'), 'utf8'));
  assert.deepEqual(models2.models['custom-model'], { temperature: 0.3, is_pinned: true });
  assert.equal(models2.models['Qwen4-35B-A3B-UD-Q6_K_XL'].temperature, 0.9);
  assert.equal(models2.models['Qwen4-35B-A3B-UD-Q6_K_XL'].external_engine, 'splash');
});

test('LaunchAgent run script skips cleanly when omlx-cli is absent', (t) => {
  const home = sandbox(t);
  const binDir = path.join(home, 'bin');
  mkdirSync(binDir);
  const calls = path.join(home, 'calls');
  makeStub(binDir, 'launchctl', `#!/bin/sh\necho "launchctl $*" >> ${JSON.stringify(calls)}\n`);
  const missing = path.join(home, 'missing-omlx-cli');
  const script = render(home, SCRIPT_TMPL, { OMLX_CLI: missing });
  assert.match(script, /binary=absent/);

  const result = spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, OMLX_CLI: missing, PATH: `${binDir}:/usr/bin:/bin` },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /omlx not loaded/);
  assert.match(readFileSync(calls, 'utf8'), /bootout .*dev\.jasonmatthew\.splash-qwen4/);
});

test('LaunchAgent run script unloads legacy splash, bootstraps config, and loads omlx plist', (t) => {
  const home = sandbox(t);
  const binDir = path.join(home, 'bin');
  const localBin = path.join(home, '.local/bin');
  mkdirSync(binDir, { recursive: true });
  mkdirSync(localBin, { recursive: true });
  const omlxBin = makeStub(binDir, 'omlx-cli', '#!/bin/sh\nexit 0\n');
  const calls = path.join(home, 'calls');
  makeStub(binDir, 'launchctl', `#!/bin/sh\necho "launchctl $*" >> ${JSON.stringify(calls)}\n`);
  makeStub(localBin, 'omlx-bootstrap-config', `#!/bin/sh\necho "bootstrap" >> ${JSON.stringify(calls)}\n`);
  const agents = path.join(home, 'Library/LaunchAgents');
  mkdirSync(agents, { recursive: true });
  const plist = path.join(agents, 'dev.jasonmatthew.omlx.plist');
  writeFileSync(plist, '<plist/>');

  const script = render(home, SCRIPT_TMPL, { OMLX_CLI: omlxBin });
  assert.match(script, /binary=present/);
  const result = spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: { ...process.env, HOME: home, OMLX_CLI: omlxBin, PATH: `${binDir}:/usr/bin:/bin` },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /omlx agent loaded/);
  const lines = readFileSync(calls, 'utf8').trim().split('\n');
  assert.match(lines[0], /^launchctl bootout gui\/\d+\/dev\.jasonmatthew\.splash-qwen4$/);
  assert.equal(lines[1], 'bootstrap');
  assert.equal(lines[2], `launchctl unload ${plist}`);
  assert.equal(lines[3], `launchctl load -w ${plist}`);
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

test('ask-local supports --list, aliases, thinking kwargs, SSE streaming, and --no-stream', async (t) => {
  const requests = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        object: 'list',
        data: [
          { id: 'Qwen4-35B-A3B-UD-Q6_K_XL' },
          { id: 'mlx-community--NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp' },
        ],
      }));
      return;
    }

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

  // 1. --list prints available model IDs.
  const listRes = await runAsync('python3', [ASK_LOCAL, '--url', baseUrl, '--list']);
  assert.equal(listRes.status, 0, listRes.stderr);
  assert.deepEqual(listRes.stdout.trim().split('\n'), [
    'Qwen4-35B-A3B-UD-Q6_K_XL',
    'mlx-community--NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp',
  ]);

  // 2. Default model, non-thinking with stdin + prompt args.
  const r1 = await runAsync('python3', [ASK_LOCAL, '--url', baseUrl, 'Explain this'], 'def f(): pass\n');
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r1.stdout, 'Hello world\n');
  assert.equal(requests[0].url, '/v1/chat/completions');
  assert.equal(requests[0].body.model, 'Qwen4-35B-A3B-UD-Q6_K_XL');
  assert.equal(requests[0].body.reasoning_effort, 'off');
  assert.deepEqual(requests[0].body.chat_template_kwargs, { enable_thinking: false });
  assert.equal(requests[0].body.temperature, 0.7);
  assert.equal(requests[0].body.top_p, 0.8);
  assert.equal(requests[0].body.top_k, 20);
  assert.equal(requests[0].body.presence_penalty, 1.5);
  assert.equal(requests[0].body.stream, true);
  assert.equal(requests[0].body.messages[0].content, 'Explain this\n\ndef f(): pass');

  // 3. NemoChonk alias + thinking mode (-t) with --show-thinking and --thinking-budget.
  const r2 = await runAsync('python3', [ASK_LOCAL, '--url', baseUrl, '-m', 'nemochonk', '-t', '--show-thinking', '--thinking-budget', '1024', 'Solve']);
  assert.equal(r2.status, 0, r2.stderr);
  assert.equal(r2.stdout, 'Hello world\n');
  assert.equal(r2.stderr, 'hmm\n');
  assert.equal(requests[1].body.model, 'mlx-community--NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp');
  assert.equal(requests[1].body.reasoning_effort, 'high');
  assert.equal(requests[1].body.thinking_budget, 1024);
  assert.equal('chat_template_kwargs' in requests[1].body, false);
  assert.equal('temperature' in requests[1].body, false);
  assert.equal('top_p' in requests[1].body, false);
  assert.equal('top_k' in requests[1].body, false);
  assert.equal('min_p' in requests[1].body, false);
  assert.equal('presence_penalty' in requests[1].body, false);
  assert.equal('repetition_penalty' in requests[1].body, false);

  // 3b. NemoChonk default (no -t) maps effort off -> low and omits Qwen sampling & thinking_budget.
  const r2b = await runAsync('python3', [ASK_LOCAL, '--url', baseUrl, '-m', 'nemochonk', 'Quick']);
  assert.equal(r2b.status, 0, r2b.stderr);
  assert.equal(r2b.stdout, 'Hello world\n');
  assert.equal(requests[2].body.model, 'mlx-community--NemoChonk-Nano-95B-A7B-Preview-oQ4e-mtp');
  assert.equal(requests[2].body.reasoning_effort, 'low');
  assert.equal('thinking_budget' in requests[2].body, false);
  assert.equal('chat_template_kwargs' in requests[2].body, false);
  assert.equal('temperature' in requests[2].body, false);
  assert.equal('top_p' in requests[2].body, false);
  assert.equal('top_k' in requests[2].body, false);
  assert.equal('presence_penalty' in requests[2].body, false);

  // 4. --no-stream with qwen38 alias, explicit --effort xhigh, and --system.
  const r3 = await runAsync('python3', [ASK_LOCAL, '--url', baseUrl, '-m', 'qwen38', '--no-stream', '--effort', 'xhigh', '-s', 'Be brief', 'Hi']);
  assert.equal(r3.status, 0, r3.stderr);
  assert.equal(r3.stdout, 'Full reply\n');
  assert.equal(requests[3].body.model, 'mlx-community--Qwen3.8-27B-4bit');
  assert.equal(requests[3].body.stream, false);
  assert.equal(requests[3].body.reasoning_effort, 'xhigh');
  assert.deepEqual(requests[3].body.messages, [
    { role: 'system', content: 'Be brief' },
    { role: 'user', content: 'Hi' },
  ]);
});

test('ask-local fails cleanly with actionable oMLX stderr when server is unreachable', async (t) => {
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));

  const res = spawnSync('python3', [ASK_LOCAL, '--url', `http://127.0.0.1:${port}`, 'hello'], {
    input: '',
    encoding: 'utf8',
  });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /omlx\.log/);
  assert.match(res.stderr, /launchctl list \| grep dev\.jasonmatthew\.omlx/);
});
