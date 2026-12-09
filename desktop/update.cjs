// Engine updates from GitHub Releases.
//
// A release vX.Y.Z may carry runtime-X.Y.Z.json (the engine files as text) and runtime-X.Y.Z.json.sig
// (Ed25519 signature, base64). The app downloads both, checks the signature against PUBLIC_KEY,
// stores the bundle under userData/updates and writes it over userData/runtime on the next start.
// If the bundle is missing, unsigned or needs a newer app (shell), the user is sent to the release page.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { SHELL_API, safeRuntimePath } = require('./runtime.cjs');

const REPO = 'edw1n1994/kkul-escape';
const API_BASE = 'https://api.github.com';
// Private key: .local/update-signing/runtime-ed25519.pem (never committed). See scripts/runtime-bundle.mjs.
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAqOiJzo/Xmu35MUG6rHCp/2kjFBr5ojhzsOpBn4aJ+Ck=
-----END PUBLIC KEY-----
`;
const BUNDLE_FORMAT = 1;
const MAX_BUNDLE_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 20000;

function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(value ?? '').trim());
  return match ? match.slice(1).map(Number) : null;
}
function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) throw new Error(`버전 형식을 알 수 없습니다: ${a} / ${b}`);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

function makeBundle({ version, shell, commit, files }) {
  return Buffer.from(JSON.stringify({ format: BUNDLE_FORMAT, version, shell, commit, files }));
}
function signBundle(data, privateKey) {
  return crypto.sign(null, data, privateKey).toString('base64') + '\n';
}
// Returns the parsed bundle only when the signature and every field check out.
function verifyBundle(data, signature, publicKey = PUBLIC_KEY) {
  const sig = Buffer.from(String(signature).trim(), 'base64');
  let valid = false;
  try { valid = sig.length === 64 && crypto.verify(null, data, publicKey, sig); } catch { valid = false; }
  if (!valid) throw new Error('엔진 묶음의 서명이 맞지 않습니다.');
  const bundle = JSON.parse(Buffer.from(data).toString('utf8'));
  if (bundle?.format !== BUNDLE_FORMAT) throw new Error(`지원하지 않는 엔진 묶음 형식입니다 (${bundle?.format}).`);
  if (!parseVersion(bundle.version) || !Number.isInteger(bundle.shell) || bundle.shell < 1) throw new Error('엔진 묶음의 버전 정보가 올바르지 않습니다.');
  const files = bundle.files && typeof bundle.files === 'object' ? Object.entries(bundle.files) : [];
  if (!files.length || typeof bundle.files['ui/server.mjs'] !== 'string') throw new Error('엔진 묶음에 필수 파일이 없습니다.');
  const unsafe = files.find(([file, content]) => !safeRuntimePath(file) || typeof content !== 'string');
  if (unsafe) throw new Error(`엔진 묶음에 허용되지 않은 파일이 있습니다: ${unsafe[0]}`);
  return bundle;
}

// Reduces a GitHub release to what the updater needs.
function readRelease(release) {
  const version = parseVersion(release?.tag_name) ? String(release.tag_name).replace(/^v/, '') : null;
  if (!version || release.draft || release.prerelease) return null;
  const assets = new Map((release.assets || []).map(asset => [asset.name, asset.browser_download_url]));
  return { version, page: release.html_url, bundleUrl: assets.get(`runtime-${version}.json`), signatureUrl: assets.get(`runtime-${version}.json.sig`) };
}

function createUpdater({ userData, appVersion, fetch = globalThis.fetch, apiBase = API_BASE, repo = REPO, publicKey = PUBLIC_KEY, shellApi = SHELL_API }) {
  const dir = path.join(userData, 'updates');
  const stateFile = path.join(dir, 'state.json');
  const bundleFile = version => path.join(dir, `runtime-${version}.json`);
  const releasePage = `https://github.com/${repo}/releases/latest`;

  function state() {
    try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {}; } catch { return {}; }
  }
  function save(next) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(stateFile + '.tmp', JSON.stringify(next, null, 2));
    fs.renameSync(stateFile + '.tmp', stateFile);
    return next;
  }
  const update = patch => save({ ...state(), ...patch });
  function removeBundles(keep) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return; }
    for (const name of names) {
      if (/^runtime-.+\.json(\.sig|\.tmp|\.sig\.tmp)?$/.test(name) && !(keep && name.startsWith(`runtime-${keep}.json`))) fs.rmSync(path.join(dir, name), { force: true });
    }
  }

  // The bundle to run at start, or null to use the engine built into the app.
  function loadStaged() {
    const staged = state().staged;
    if (!staged) return null;
    const drop = () => { removeBundles(); update({ staged: null }); return null; };
    try {
      if (compareVersions(staged.version, appVersion) <= 0) return drop(); // the app itself is as new: a full update was installed
      if (state().bad?.includes(staged.version)) return drop();
      const bundle = verifyBundle(fs.readFileSync(bundleFile(staged.version)), fs.readFileSync(bundleFile(staged.version) + '.sig', 'utf8'), publicKey);
      if (bundle.version !== staged.version || bundle.shell > shellApi) return drop();
      return { version: bundle.version, bundle };
    } catch { return drop(); }
  }

  function markBad(version, reason) {
    const current = state();
    removeBundles();
    save({ ...current, staged: null, bad: [...new Set([...(current.bad || []), version])], lastFailure: { version, reason: String(reason || ''), at: new Date().toISOString() } });
  }

  async function get(url, accept, limit) {
    const response = await fetch(url, { headers: { accept, 'user-agent': 'kkul-escape-updater' }, redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0') throw new Error('GitHub 조회 한도(시간당 60회)를 넘었습니다. 잠시 후 다시 확인해 주세요.');
    if (!response.ok) throw Object.assign(new Error(`GitHub 응답 오류 (HTTP ${response.status})`), { status: response.status });
    if (Number(response.headers.get('content-length')) > limit) throw new Error('받은 파일이 너무 큽니다.');
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > limit) throw new Error('받은 파일이 너무 큽니다.');
    return data;
  }

  // Looks at the latest GitHub release. Results:
  //   latest — nothing newer; staged — engine update downloaded, applies on next start;
  //   full   — a newer app must be downloaded from `page`; none — no usable release.
  async function check(currentVersion = appVersion) {
    const started = new Date().toISOString();
    let release;
    try {
      release = JSON.parse(await get(`${apiBase}/repos/${repo}/releases/latest`, 'application/vnd.github+json', 1024 * 1024));
    } catch (err) {
      if (err.status === 404) return { status: 'none', reason: '공개된 릴리즈가 없습니다.' };
      update({ lastCheck: started, lastError: err.message });
      throw err;
    }
    const info = readRelease(release);
    if (!info) return { status: 'none', reason: '최신 릴리즈의 버전 형식을 알 수 없습니다.' };
    const page = /^https:\/\/github\.com\//.test(info.page || '') ? info.page : releasePage;
    const result = (status, reason) => { update({ lastCheck: started, lastError: null }); return { status, version: info.version, current: currentVersion, page, ...(reason && { reason }) }; };
    if (compareVersions(info.version, currentVersion) <= 0) return result('latest');
    if (state().staged?.version === info.version && loadStaged()) return result('staged');
    if (state().bad?.includes(info.version)) return result('full', '이 버전의 엔진 업데이트가 이 컴퓨터에서 시작되지 않았습니다.');
    if (!info.bundleUrl || !info.signatureUrl) return result('full', '이 릴리즈에는 엔진 업데이트 파일이 없습니다.');
    const data = await get(info.bundleUrl, 'application/octet-stream', MAX_BUNDLE_BYTES);
    const signature = (await get(info.signatureUrl, 'application/octet-stream', 4096)).toString('utf8');
    let bundle;
    try { bundle = verifyBundle(data, signature, publicKey); } catch (err) { return result('full', err.message); }
    if (bundle.version !== info.version) return result('full', `엔진 묶음 버전(${bundle.version})이 릴리즈(${info.version})와 다릅니다.`);
    if (bundle.shell > shellApi) return result('full', '이번 버전은 앱 본체가 바뀌어 새로 받아 설치해야 합니다.');
    fs.mkdirSync(dir, { recursive: true });
    const file = bundleFile(info.version);
    fs.writeFileSync(file + '.tmp', data); fs.renameSync(file + '.tmp', file);
    fs.writeFileSync(file + '.sig.tmp', signature); fs.renameSync(file + '.sig.tmp', file + '.sig');
    removeBundles(info.version);
    update({ staged: { version: info.version, shell: bundle.shell, commit: bundle.commit || null, at: started } });
    return result('staged');
  }

  return { check, loadStaged, markBad, state, update, dir };
}

// Start the backend from the staged engine when there is one; fall back to the built-in engine.
// A staged engine is marked bad only when the built-in engine then starts, so a busy port or a
// missing browser does not discard a good update.
async function startRuntime({ updater, bundledDir, runtimeDir, appVersion, launch, stop, copyRuntime, writeBundle }) {
  const staged = updater?.loadStaged() || null;
  let stagedError;
  if (staged) {
    try {
      writeBundle(staged.bundle, runtimeDir);
      return { ...(await launch()), runtimeVersion: staged.version };
    } catch (err) {
      stagedError = err;
      await stop();
    }
  }
  copyRuntime(bundledDir, runtimeDir);
  const started = await launch();
  if (stagedError) updater.markBad(staged.version, stagedError.message);
  return { ...started, runtimeVersion: appVersion, failedVersion: stagedError ? staged.version : undefined };
}

module.exports = { createUpdater, startRuntime, verifyBundle, makeBundle, signBundle, readRelease, compareVersions, parseVersion, PUBLIC_KEY, REPO };
