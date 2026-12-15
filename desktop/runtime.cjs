const fs = require('node:fs');
const path = require('node:path');

// Explicit allowlist: never ship local.env, booking logs or screenshots.
// The engine update bundle (scripts/runtime-bundle.mjs) reads this list from the released commit.
const RUNTIME_FILES = ['unlock.mjs', 'ext/inject.js', 'ui/public/index.html', 'ui/public/classic.html', 'ui/public/app.js', 'ui/public/guided.js', 'ui/public/guided.css',
  'ui/server.mjs', 'ui/runner.mjs', 'ui/lib.mjs', 'ui/sites.mjs', 'ui/dps.mjs', 'ui/zw-submit.mjs', 'ui/recaptcha-click.mjs', 'ui/naver.mjs', 'ui/naver-browser.mjs', 'ui/naver-products.json', 'ui/unlock-status.mjs', 'ui/rhe.mjs', 'ui/pagetoday.mjs', 'ui/oasis.mjs'];
// Seed files hold what the app learns at run time. They are written only when missing.
const RUNTIME_SEEDS = ['ui/zw-open-times.json'];
// Contract between desktop/main.cjs and ui/server.mjs (env vars, IPC messages) and the Electron Node version.
// Bump it when that contract changes, or when the app itself gains something users should get (2: normal-mode
// Google sign-in menu): older apps then get "download the new app" instead of an engine update.
const SHELL_API = 2;
// Engine bundles may only contain text files in these places.
const RUNTIME_PATH = /^(?:unlock\.mjs|ext\/[\w.-]+\.js|ui\/[\w.-]+\.(?:mjs|json)|ui\/public\/[\w.-]+\.(?:html|js|css))$/;
const safeRuntimePath = file => typeof file === 'string' && RUNTIME_PATH.test(file) && !file.split('/').includes('..');

function copyRuntime(source, destination) {
  for (const file of RUNTIME_FILES) {
    const target = path.join(destination, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(source, file), target);
  }
  for (const file of RUNTIME_SEEDS) {
    const target = path.join(destination, file);
    if (!fs.existsSync(target)) fs.copyFileSync(path.join(source, file), target);
  }
}

// Writes a verified engine bundle ({ files: { path: text } }) over the runtime folder.
function writeBundle(bundle, destination) {
  const entries = Object.entries(bundle.files);
  const unsafe = entries.find(([file, content]) => !safeRuntimePath(file) || typeof content !== 'string');
  if (unsafe) throw new Error(`엔진 묶음에 허용되지 않은 파일이 있습니다: ${unsafe[0]}`);
  for (const [file, content] of entries) {
    const target = path.join(destination, file);
    if (RUNTIME_SEEDS.includes(file) && fs.existsSync(target)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

function browserCandidates(platform, env = process.env) {
  if (platform === 'darwin') return [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    path.join(env.HOME || '', 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
  return [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]
    .filter(Boolean).flatMap(base => [path.join(base, 'Google/Chrome/Application/chrome.exe'),
      path.join(base, 'Microsoft/Edge/Application/msedge.exe')]);
}
module.exports = { copyRuntime, writeBundle, browserCandidates, safeRuntimePath, RUNTIME_FILES, RUNTIME_SEEDS, SHELL_API };
