const { app, BrowserWindow, dialog, Menu, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { copyRuntime, writeBundle, browserCandidates } = require('./runtime.cjs');
const { createUpdater, startRuntime } = require('./update.cjs');
const { loginCommand, profileInUse, waitProfileFree, closeBrowser } = require('./login-browser.cjs');

const smoke = process.argv.includes('--desktop-smoke');
if (smoke) app.setPath('userData', process.env.KKUL_SMOKE_DIR || path.join(app.getPath('temp'), `kkul-smoke-${process.pid}`));
// KKUL_UPDATE_API: 테스트용 가짜 GitHub API 주소. 개발 실행(npm start)과 스모크 검사는 이 값이 있을 때만 업데이트를 쓴다.
const updateApi = process.env.KKUL_UPDATE_API;
const updatesEnabled = smoke ? !!updateApi : (app.isPackaged || !!updateApi);
const UPDATE_INTERVAL = 6 * 60 * 60 * 1000;
let win, backend, quitting = false, origin, updater, runtimeVersion;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

const bookingProfile = () => path.join(app.getPath('userData'), 'booking-browser');
const browserBinary = () => {
  const binary = browserCandidates(process.platform).find(file => fs.existsSync(file));
  if (!binary) throw new Error('Google Chrome 또는 Microsoft Edge를 설치한 후 앱을 다시 실행해 주세요.');
  return binary;
};
// The debugging port of the booking browser, or null when it is not running.
async function runningPort(profile = bookingProfile()) {
  try {
    const [port, endpoint] = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
    if (!/^\d+$/.test(port)) return null;
    const info = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(800) }).then(r => r.json());
    return new URL(info.webSocketDebuggerUrl).pathname === endpoint ? Number(port) : null;
  } catch { return null; }
}

async function browserPort() {
  const profile = bookingProfile();
  const existing = () => runningPort(profile);
  const running = await existing();
  if (running) return running;
  const binary = browserBinary();
  fs.mkdirSync(profile, { recursive: true });
  const args = [`--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', 'about:blank'];
  const child = process.platform === 'darwin'
    ? spawn('/usr/bin/open', ['-n', '-a', binary.split('/Contents/')[0], '--args', ...args], { detached: true, stdio: 'ignore' })
    : spawn(binary, args, { detached: true, stdio: 'ignore' });
  let launchError;
  child.on('error', err => { launchError = err; });
  child.unref();
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    if (launchError) throw launchError;
    const port = await existing();
    if (port) return port;
    await pause(250);
  }
  throw new Error('예약용 브라우저 연결 시간이 초과되었습니다. 앱을 다시 실행해 주세요.');
}

let connecting, loginMode = false;
function ensureBrowser() {
  // While the profile is open for signing in, starting the booking browser would only add a tab to that window.
  if (loginMode) return Promise.reject(new Error('Google 로그인용 브라우저가 열려 있습니다. 로그인한 뒤 그 브라우저를 종료하고 다시 연결해 주세요.'));
  if (!connecting) connecting = browserPort().finally(() => { connecting = null; });
  return connecting;
}

function stopBackend() {
  const child = backend;
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const exited = new Promise(resolve => child.once('exit', resolve));
  child.kill();
  return Promise.race([exited, pause(3000)]);
}

async function launchBackend(runtime, cdpPort) {
  const log = fs.openSync(path.join(app.getPath('userData'), 'desktop.log'), 'a');
  backend = spawn(process.execPath, [path.join(runtime, 'ui/server.mjs')], {
    cwd: path.join(runtime, 'ui'),
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PORT: smoke ? '0' : '18899', BIND: '127.0.0.1', CDP_PORT: String(cdpPort), DESKTOP_APP: '1' },
    stdio: ['ignore', log, log, 'ipc'], windowsHide: true,
  });
  fs.closeSync(log);
  const serverChild = backend;
  serverChild.on('message', async msg => {
    if (msg?.type !== 'browser:ensure' || quitting) return;
    let result;
    try { result = { port: smoke ? 1 : await ensureBrowser() }; }
    catch (err) { result = { error: err.message }; }
    if (serverChild.connected) serverChild.send({ type: 'browser:ready', id: msg.id, ...result }, () => {});
  });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('앱 서버를 시작하지 못했습니다. desktop.log를 확인해 주세요.')), 15000);
    backend.once('error', err => { clearTimeout(timer); reject(err); });
    backend.once('exit', code => { clearTimeout(timer); reject(new Error(`앱 서버가 종료되었습니다 (${code}). 포트 18899 사용 여부와 desktop.log를 확인해 주세요.`)); });
    backend.once('message', msg => { clearTimeout(timer); resolve(msg.port); });
  });
  return { port };
}

async function start() {
  const runtime = path.join(app.getPath('userData'), 'runtime');
  const cdpPort = smoke ? 1 : await ensureBrowser();
  const started = await startRuntime({
    updater, runtimeDir: runtime, appVersion: app.getVersion(), copyRuntime, writeBundle,
    bundledDir: app.isPackaged ? path.join(process.resourcesPath, 'runtime') : path.join(__dirname, '..'),
    launch: () => launchBackend(runtime, cdpPort), stop: stopBackend,
  });
  const { port } = started;
  runtimeVersion = started.runtimeVersion;
  buildMenu();
  origin = `http://127.0.0.1:${port}`;
  backend.on('exit', () => { if (!quitting) { dialog.showErrorBox('서버 종료', '앱 서버가 종료되었습니다. 앱을 다시 실행해 주세요.'); app.quit(); } });
  win = new BrowserWindow({ width: 1280, height: 900, minWidth: 900, minHeight: 650,
    title: '예약도우미', show: false,
    icon: path.join(__dirname, 'assets', 'honey-pot-transparent.png'),
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
  const external = url => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); };
  win.webContents.setWindowOpenHandler(({ url }) => { external(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== origin) { event.preventDefault(); external(url); }
  });
  win.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  win.on('close', event => {
    if (!quitting && !smoke) {
      const choice = dialog.showMessageBoxSync(win, { type: 'question', buttons: ['계속 사용', '앱 종료'], defaultId: 0, cancelId: 0,
        message: '앱을 종료할까요?', detail: '진행 중인 예약 대기는 중단됩니다. 예약용 브라우저는 그대로 유지됩니다.' });
      if (choice === 0) event.preventDefault();
    }
  });
  await win.loadURL(origin);
  if (smoke) {
    const result = await win.webContents.executeJavaScript(`(async () => { await setSite('naver'); const recovery = await fetch('/api/browser/reconnect', { method: 'POST' }).then(r => r.json()); return { browserRecovered: recovery.ok && recovery.port === 1, title: document.title, inputs: document.querySelectorAll('input').length, nodeExposed: typeof require !== 'undefined', naverTheme: document.getElementById('theme').value }; })()`);
    if (!result.browserRecovered || !result.title || !result.inputs || result.nodeExposed || result.naverTheme !== '6627331') throw new Error('화면 검증 실패: ' + JSON.stringify(result));
    result.runtimeVersion = runtimeVersion;
    if (started.failedVersion) result.failedVersion = started.failedVersion;
    if (updater) result.update = await updater.check(runtimeVersion);
    console.log('DESKTOP_SMOKE_OK ' + JSON.stringify(result));
    app.quit();
  } else {
    win.show();
    if (started.failedVersion) dialog.showMessageBox(win, { type: 'warning', message: `받아 둔 새 버전 ${started.failedVersion} 이 시작되지 않아 기본 버전으로 실행했습니다.`, detail: '이 버전은 다시 적용하지 않습니다. 다음 버전이 나오면 다시 안내합니다.' });
    if (updater) {
      setTimeout(() => checkForUpdates(false), 5000);
      setInterval(() => checkForUpdates(false), UPDATE_INTERVAL).unref();
    }
  }
}

// Asks the running server whether a reservation is waiting or being prepared.
async function reservationBusy() {
  try {
    const log = await fetch(`${origin}/api/log`, { signal: AbortSignal.timeout(2000) }).then(r => r.json());
    return !!(log.running || log.preparing);
  } catch { return false; }
}

let checking = false;
async function checkForUpdates(manual) {
  if (!updater || checking || quitting) return;
  checking = true;
  try {
    const result = await updater.check(runtimeVersion);
    if (result.status === 'latest' || result.status === 'none') {
      if (manual) await dialog.showMessageBox(win, { type: 'info', message: '최신 버전을 사용하고 있습니다.', detail: `현재 버전 ${runtimeVersion}${result.reason ? `\n${result.reason}` : ''}` });
      return;
    }
    // 자동 확인은 같은 안내를 한 번만 띄운다.
    const notice = `${result.version}:${result.status}`;
    if (!manual && updater.state().notified === notice) return;
    updater.update({ notified: notice });
    if (result.status === 'staged') {
      const busy = await reservationBusy();
      const { response } = await dialog.showMessageBox(win, {
        type: 'info', buttons: ['지금 재시작', '나중에'], defaultId: busy ? 1 : 0, cancelId: 1,
        message: `새 버전 ${result.version} 을 받아 두었습니다.`,
        detail: (busy ? '지금 예약 대기가 진행 중입니다. 재시작하면 대기가 중단됩니다.\n' : '')
          + `현재 ${runtimeVersion} → ${result.version}. '나중에'를 누르면 다음에 앱을 실행할 때 적용됩니다. 예약용 브라우저는 그대로 유지됩니다.`,
      });
      if (response === 0) { app.relaunch(); app.quit(); }
    } else if (result.status === 'full') {
      const { response } = await dialog.showMessageBox(win, {
        type: 'info', buttons: ['다운로드 페이지 열기', '나중에'], defaultId: 0, cancelId: 1,
        message: `새 버전 ${result.version} 이 있습니다.`,
        detail: `이 버전은 앱을 새로 받아 교체해야 합니다.${result.reason ? `\n(${result.reason})` : ''}\n현재 ${runtimeVersion}`,
      });
      if (response === 0) shell.openExternal(result.page);
    }
  } catch (err) {
    if (manual) await dialog.showMessageBox(win, { type: 'warning', message: '업데이트를 확인하지 못했습니다.', detail: err.message });
  } finally { checking = false; }
}

// Opens the Google sign-in page in the booking browser. Signing in is done by the user.
async function openGoogleLogin() {
  try {
    const port = await ensureBrowser();
    const res = await fetch(`http://127.0.0.1:${port}/json/new?https://accounts.google.com/`, { method: 'PUT', signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`예약용 브라우저가 새 탭을 열지 못했습니다 (HTTP ${res.status}).`);
    const { id } = await res.json();
    if (id) await fetch(`http://127.0.0.1:${port}/json/activate/${id}`, { signal: AbortSignal.timeout(3000) }).catch(() => {});
    await dialog.showMessageBox(win, { type: 'info', message: '예약용 브라우저에 Google 로그인 화면을 열었습니다.',
      detail: '예약용 브라우저 창에서 직접 로그인하세요. 한 번 로그인하면 앱을 다시 켜도 유지됩니다.\n이 브라우저의 프로필(booking-browser 폴더)은 지우지 말고 계속 쓰세요.' });
  } catch (err) {
    await dialog.showMessageBox(win, { type: 'warning', message: 'Google 로그인 화면을 열지 못했습니다.', detail: `${err.message}\n예약용 브라우저 주소창에 accounts.google.com 을 직접 입력해도 됩니다.` });
  }
}

// For when Google refuses the sign-in inside the booking browser: closes it, opens the same profile as an
// ordinary browser for the user to sign in, then reconnects once that browser has been quit.
async function googleLoginNormalMode() {
  if (loginMode) return;
  if (await reservationBusy()) {
    await dialog.showMessageBox(win, { type: 'warning', message: '예약 대기 중에는 사용할 수 없습니다.', detail: '예약을 중단한 뒤 다시 시도해 주세요.' });
    return;
  }
  const quitHint = process.platform === 'darwin' ? '완전히 종료(Cmd+Q)' : '창을 모두 닫아 종료';
  const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: ['닫고 일반 모드로 열기', '취소'], defaultId: 0, cancelId: 1,
    message: '예약용 브라우저를 닫고 일반 모드로 다시 엽니다.',
    detail: 'Google 이 "브라우저 또는 앱이 안전하지 않을 수 있습니다"라며 로그인을 막을 때 사용합니다.\n예약용 브라우저에 열려 있는 탭(캡차·결제 화면 포함)은 모두 닫힙니다.' });
  if (response !== 0) return;
  loginMode = true;
  try {
    const profile = bookingProfile(), binary = browserBinary();
    const port = await runningPort(profile);
    if (port) await closeBrowser(port);
    if (!await waitProfileFree(profile)) throw new Error(`예약용 브라우저가 종료되지 않았습니다. 직접 ${quitHint}한 뒤 다시 시도해 주세요.`);
    const { command, args } = loginCommand(process.platform, binary, profile);
    await new Promise((resolve, reject) => {
      const child = spawn(command, args, { detached: true, stdio: 'ignore' });
      child.once('error', reject);
      child.once('spawn', resolve);
      child.unref();
    });
    await pause(1500); // Gives the browser time to mark the profile as in use.
    for (;;) {
      await dialog.showMessageBox(win, { type: 'info', buttons: ['다시 연결'], message: '일반 모드로 열었습니다. 그 창에서 Google 에 로그인하세요.',
        detail: `로그인을 마치면 그 브라우저를 ${quitHint}한 뒤 [다시 연결]을 누르세요.` });
      if (!profileInUse(profile)) break;
      await dialog.showMessageBox(win, { type: 'warning', message: '로그인용 브라우저가 아직 열려 있습니다.', detail: `그 브라우저를 ${quitHint}한 뒤 다시 눌러 주세요.` });
    }
  } catch (err) {
    await dialog.showMessageBox(win, { type: 'warning', message: 'Google 로그인용 브라우저를 열지 못했습니다.', detail: err.message });
  } finally { loginMode = false; }
  // The page's own reconnect handler starts the booking browser again and refreshes its state.
  if (win && !win.isDestroyed()) win.webContents.executeJavaScript(`typeof reconnectBrowser === 'function' && reconnectBrowser()`).catch(() => {});
}

function buildMenu() {
  const version = runtimeVersion || app.getVersion();
  const engineNewer = runtimeVersion && runtimeVersion !== app.getVersion();
  if (process.platform === 'darwin') app.setAboutPanelOptions({ applicationVersion: version, ...(engineNewer && { version: `앱 ${app.getVersion()}` }) });
  const help = [{ label: '앱 데이터 폴더 열기', click: () => shell.openPath(app.getPath('userData')) }];
  if (!smoke) help.push({ label: '예약용 브라우저에서 Google 로그인 열기…', click: openGoogleLogin },
    { label: 'Google 로그인이 막힐 때 — 일반 모드로 열기…', click: googleLoginNormalMode });
  if (updater) help.push({ type: 'separator' }, { label: `업데이트 확인… (현재 ${version})`, click: () => checkForUpdates(true) });
  if (updater && engineNewer) help.push({
    label: `기본 버전(${app.getVersion()})으로 되돌리기`,
    click: async () => {
      const { response } = await dialog.showMessageBox(win, { type: 'question', buttons: ['되돌리고 재시작', '취소'], defaultId: 1, cancelId: 1,
        message: `받아 둔 버전 ${runtimeVersion} 을 지우고 ${app.getVersion()} 으로 되돌릴까요?`, detail: '진행 중인 예약 대기는 중단됩니다. 이 버전은 다시 받지 않고, 다음 버전이 나오면 다시 안내합니다.' });
      if (response === 0) { updater.markBad(runtimeVersion, '사용자가 되돌림'); app.relaunch(); app.quit(); }
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ label: '예약도우미', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'quit' }] }] : []),
    { label: '편집', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: '보기', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
    { label: '도움말', submenu: help },
  ]));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
  app.whenReady().then(async () => {
    if (updatesEnabled) updater = createUpdater({ userData: app.getPath('userData'), appVersion: app.getVersion(), ...(updateApi && { apiBase: updateApi }) });
    buildMenu();
    await start();
  }).catch(err => { if (smoke) console.error(err); else dialog.showErrorBox('실행할 수 없습니다', err.message); process.exitCode = 1; app.quit(); });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', event => {
    if (backend && backend.exitCode === null && !quitting) {
      event.preventDefault(); quitting = true;
      backend.once('exit', () => app.quit());
      if (backend.connected) backend.send({ type: 'shutdown' });
      else backend.kill();
      setTimeout(() => { if (backend.exitCode === null) backend.kill(); app.quit(); }, 4000).unref();
    } else { quitting = true; }
  });
}
