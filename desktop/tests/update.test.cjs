const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { copyRuntime, writeBundle, safeRuntimePath, RUNTIME_FILES, RUNTIME_SEEDS, SHELL_API } = require('../runtime.cjs');
const { createUpdater, startRuntime, verifyBundle, makeBundle, signBundle, readRelease, compareVersions, PUBLIC_KEY } = require('../update.cjs');
const root = path.resolve(__dirname, '../..');
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const API = 'https://api.test';

const repoFiles = () => Object.fromEntries([...RUNTIME_FILES, ...RUNTIME_SEEDS].map(file => [file, fs.readFileSync(path.join(root, file), 'utf8')]));
function bundleFor(version, { shell = SHELL_API, files = { 'ui/server.mjs': '// test' }, key = privateKey } = {}) {
  const data = makeBundle({ version, shell, commit: 'test', files });
  return { data, sig: signBundle(data, key) };
}
// Fake GitHub: /repos/<repo>/releases/latest plus download URLs.
function fakeGitHub(version, assets = {}, { status = 200 } = {}) {
  const calls = [];
  const fetch = async url => {
    calls.push(url);
    const body = url.endsWith('/releases/latest')
      ? JSON.stringify({ tag_name: `v${version}`, draft: false, prerelease: false, html_url: `https://github.com/edw1n1994/kkul-escape/releases/tag/v${version}`,
        assets: Object.keys(assets).map(name => ({ name, browser_download_url: `https://dl.test/${name}` })) })
      : assets[url.replace('https://dl.test/', '')];
    if (status !== 200 || body === undefined) return new Response('', { status: status !== 200 ? status : 404 });
    return new Response(body);
  };
  return { fetch, calls };
}
function withDir(fn) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kkul-update-'));
    try { await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  };
}
const updaterIn = (dir, github, appVersion = '1.4.0') => createUpdater({ userData: dir, appVersion, fetch: github.fetch, apiBase: API, publicKey });
const assetsFor = (version, bundle) => ({ [`runtime-${version}.json`]: bundle.data, [`runtime-${version}.json.sig`]: bundle.sig });

test('versions compare numerically and reject other formats', () => {
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0);
  assert.equal(compareVersions('v1.4.0', '1.4.0'), 0);
  assert.ok(compareVersions('1.4.0', '1.4.1') < 0);
  assert.throws(() => compareVersions('1.4', '1.4.0'));
  assert.equal(readRelease({ tag_name: 'v1.5.0-beta', assets: [] }), null);
  assert.equal(readRelease({ tag_name: 'v1.5.0', prerelease: true, assets: [] }), null);
});

test('every runtime file may travel in a bundle, personal files may not', () => {
  for (const file of [...RUNTIME_FILES, ...RUNTIME_SEEDS]) assert.ok(safeRuntimePath(file), file);
  for (const file of ['ui/local.env', 'local.env', 'ui/runs.log', '../evil.mjs', 'ui/../../evil.mjs', '/etc/passwd', 'ui\\evil.mjs', 'desktop/main.cjs', 'ui/runs/a.json', 'MEMORY.md']) {
    assert.equal(safeRuntimePath(file), false, file);
  }
});

test('the embedded public key is a real Ed25519 key', () => {
  assert.equal(crypto.createPublicKey(PUBLIC_KEY).asymmetricKeyType, 'ed25519');
});

test('signature checks reject tampering, another key and unsafe paths', () => {
  const good = bundleFor('1.5.0');
  assert.equal(verifyBundle(good.data, good.sig, publicKey).version, '1.5.0');
  const tampered = Buffer.from(good.data.toString().replace('// test', '// evil'));
  assert.throws(() => verifyBundle(tampered, good.sig, publicKey), /서명/);
  const other = crypto.generateKeyPairSync('ed25519').privateKey;
  assert.throws(() => verifyBundle(good.data, signBundle(good.data, other), publicKey), /서명/);
  assert.throws(() => verifyBundle(good.data, 'not-base64!!', publicKey), /서명/);
  const unsafe = bundleFor('1.5.0', { files: { 'ui/server.mjs': '// x', '../../.ssh/authorized_keys': 'x' } });
  assert.throws(() => verifyBundle(unsafe.data, unsafe.sig, publicKey), /허용되지 않은/);
  assert.throws(() => writeBundle({ files: { 'ui/server.mjs': '', 'ui/local.env': 'x' } }, os.tmpdir()), /허용되지 않은/);
});

test('a newer signed release is downloaded, staged and loaded on next start', withDir(async dir => {
  const bundle = bundleFor('1.5.0');
  const github = fakeGitHub('1.5.0', assetsFor('1.5.0', bundle));
  const updater = updaterIn(dir, github);
  const result = await updater.check('1.4.0');
  assert.equal(result.status, 'staged');
  assert.equal(result.version, '1.5.0');
  assert.match(result.page, /^https:\/\/github\.com\//);
  assert.equal(updater.state().staged.version, '1.5.0');
  assert.equal(updater.loadStaged().version, '1.5.0');
  // Second check does not download again.
  const before = github.calls.length;
  assert.equal((await updater.check('1.4.0')).status, 'staged');
  assert.equal(github.calls.length, before + 1);
  // Running the staged engine: nothing newer.
  assert.equal((await updater.check('1.5.0')).status, 'latest');
}));

test('same or older release means latest; missing release means none', withDir(async dir => {
  assert.equal((await updaterIn(dir, fakeGitHub('1.4.0')).check('1.4.0')).status, 'latest');
  assert.equal((await updaterIn(dir, fakeGitHub('1.3.0')).check('1.4.0')).status, 'latest');
  assert.equal((await updaterIn(dir, fakeGitHub('1.5.0', {}, { status: 404 })).check('1.4.0')).status, 'none');
  await assert.rejects(updaterIn(dir, fakeGitHub('1.5.0', {}, { status: 500 })).check('1.4.0'), /HTTP 500/);
}));

test('releases that cannot be applied as an engine update ask for the full app', withDir(async dir => {
  const noBundle = await updaterIn(dir, fakeGitHub('1.5.0')).check('1.4.0');
  assert.equal(noBundle.status, 'full'); assert.match(noBundle.reason, /엔진 업데이트 파일이 없습니다/);

  const newShell = bundleFor('1.5.0', { shell: SHELL_API + 1 });
  assert.equal((await updaterIn(dir, fakeGitHub('1.5.0', assetsFor('1.5.0', newShell))).check('1.4.0')).status, 'full');

  const forged = bundleFor('1.5.0', { key: crypto.generateKeyPairSync('ed25519').privateKey });
  const forgedResult = await updaterIn(dir, fakeGitHub('1.5.0', assetsFor('1.5.0', forged))).check('1.4.0');
  assert.equal(forgedResult.status, 'full'); assert.match(forgedResult.reason, /서명/);

  // An old signed bundle re-uploaded under a new tag is refused.
  const replay = bundleFor('1.3.0');
  const replayResult = await updaterIn(dir, fakeGitHub('1.5.0', assetsFor('1.5.0', replay))).check('1.4.0');
  assert.equal(replayResult.status, 'full'); assert.match(replayResult.reason, /다릅니다/);

  assert.equal(updaterIn(dir, fakeGitHub('1.5.0')).state().staged, undefined);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'updates')).filter(name => name.startsWith('runtime-')), []);
}));

test('a staged engine is dropped after the app itself is updated or the files change', withDir(async dir => {
  const bundle = bundleFor('1.5.0');
  await updaterIn(dir, fakeGitHub('1.5.0', assetsFor('1.5.0', bundle))).check('1.4.0');
  assert.equal(updaterIn(dir, fakeGitHub('1.5.0'), '1.5.0').loadStaged(), null);
  assert.equal(fs.existsSync(path.join(dir, 'updates/runtime-1.5.0.json')), false);

  await updaterIn(dir, fakeGitHub('1.5.0', assetsFor('1.5.0', bundle))).check('1.4.0');
  fs.appendFileSync(path.join(dir, 'updates/runtime-1.5.0.json'), ' ');
  assert.equal(updaterIn(dir, fakeGitHub('1.5.0')).loadStaged(), null);
}));

test('a newer release replaces the older staged bundle', withDir(async dir => {
  await updaterIn(dir, fakeGitHub('1.5.0', assetsFor('1.5.0', bundleFor('1.5.0')))).check('1.4.0');
  await updaterIn(dir, fakeGitHub('1.6.0', assetsFor('1.6.0', bundleFor('1.6.0')))).check('1.4.0');
  const files = fs.readdirSync(path.join(dir, 'updates')).filter(name => name.startsWith('runtime-')).sort();
  assert.deepEqual(files, ['runtime-1.6.0.json', 'runtime-1.6.0.json.sig']);
}));

test('start falls back to the built-in engine and marks a failing update bad', withDir(async dir => {
  const updater = updaterIn(dir, fakeGitHub('1.5.0', assetsFor('1.5.0', bundleFor('1.5.0'))));
  await updater.check('1.4.0');
  const runtimeDir = path.join(dir, 'runtime');
  let launches = 0, stops = 0;
  const started = await startRuntime({
    updater, runtimeDir, bundledDir: root, appVersion: '1.4.0', copyRuntime, writeBundle,
    launch: async () => { if (++launches === 1) throw new Error('boom'); return { port: 1234 }; },
    stop: async () => { stops++; },
  });
  assert.deepEqual([started.port, started.runtimeVersion, started.failedVersion, launches, stops], [1234, '1.4.0', '1.5.0', 2, 1]);
  assert.ok(updater.state().bad.includes('1.5.0'));
  assert.equal(fs.readFileSync(path.join(runtimeDir, 'ui/server.mjs'), 'utf8'), fs.readFileSync(path.join(root, 'ui/server.mjs'), 'utf8'));
  // The same release is not downloaded again; the user is sent to the full app instead.
  assert.equal((await updater.check('1.4.0')).status, 'full');
}));

test('start keeps the update when the built-in engine fails too (busy port, not the update)', withDir(async dir => {
  const updater = updaterIn(dir, fakeGitHub('1.5.0', assetsFor('1.5.0', bundleFor('1.5.0'))));
  await updater.check('1.4.0');
  await assert.rejects(startRuntime({
    updater, runtimeDir: path.join(dir, 'runtime'), bundledDir: root, appVersion: '1.4.0', copyRuntime, writeBundle,
    launch: async () => { throw new Error('port busy'); }, stop: async () => {},
  }), /port busy/);
  assert.equal(updater.loadStaged().version, '1.5.0');
}));

test('a bundle of the repository engine boots the server and keeps learned open times', { timeout: 15000 }, withDir(async dir => {
  const files = repoFiles();
  files['ui/server.mjs'] = files['ui/server.mjs'].replace('#!/usr/bin/env node', '#!/usr/bin/env node\n// ENGINE_BUNDLE_MARKER');
  const bundle = bundleFor('1.5.0', { files });
  const updater = updaterIn(dir, fakeGitHub('1.5.0', assetsFor('1.5.0', bundle)));
  assert.equal((await updater.check('1.4.0')).status, 'staged');
  const runtimeDir = path.join(dir, 'runtime');
  copyRuntime(root, runtimeDir);
  fs.writeFileSync(path.join(runtimeDir, 'ui/zw-open-times.json'), '{"custom":true}');
  let child;
  const started = await startRuntime({
    updater, runtimeDir, bundledDir: root, appVersion: '1.4.0', copyRuntime, writeBundle, stop: async () => {},
    launch: async () => {
      child = fork(path.join(runtimeDir, 'ui/server.mjs'), [], { env: { ...process.env, PORT: '0', BIND: '127.0.0.1', CDP_PORT: '1' }, silent: true });
      const [message] = await once(child, 'message');
      return { port: message.port };
    },
  });
  try {
    assert.equal(started.runtimeVersion, '1.5.0');
    assert.match(fs.readFileSync(path.join(runtimeDir, 'ui/server.mjs'), 'utf8'), /ENGINE_BUNDLE_MARKER/);
    assert.equal(fs.readFileSync(path.join(runtimeDir, 'ui/zw-open-times.json'), 'utf8'), '{"custom":true}');
    assert.match(await fetch(`http://127.0.0.1:${started.port}/`).then(r => r.text()), /guided.js/);
  } finally {
    const exit = once(child, 'exit');
    child.send({ type: 'shutdown' });
    await exit;
  }
}));
