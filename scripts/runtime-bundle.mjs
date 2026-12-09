#!/usr/bin/env node
// 엔진 업데이트 묶음(runtime-X.Y.Z.json + .sig)을 만들고 확인한다. 예약 실행·네트워크 접속 없음.
//
//   node scripts/runtime-bundle.mjs keygen          서명 키 만들기 (처음 한 번)
//   node scripts/runtime-bundle.mjs build [ref]     커밋(기본 HEAD)의 파일로 dist/runtime-X.Y.Z.json(.sig) 생성
//   node scripts/runtime-bundle.mjs verify <file>   묶음 서명·내용 확인 (앱에 넣은 공개키 기준)
//
// 묶음 내용은 작업 폴더가 아니라 git 커밋에서 읽는다 → 미추적·미커밋 파일은 절대 들어가지 않는다.
// 서명 키 위치: KKUL_UPDATE_KEY 또는 <메인 작업 폴더>/.local/update-signing/runtime-ed25519.pem
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
const fail = message => { console.error(message); process.exit(1); };

function keyPath() {
  if (process.env.KKUL_UPDATE_KEY) return path.resolve(process.env.KKUL_UPDATE_KEY);
  // 빌드는 깨끗한 git worktree 에서 하므로, 키는 메인 작업 폴더의 .local 에서 찾는다.
  const common = git('rev-parse', '--path-format=absolute', '--git-common-dir').toString().trim();
  return path.join(path.dirname(common), '.local/update-signing/runtime-ed25519.pem');
}

function keygen() {
  const file = keyPath();
  if (fs.existsSync(file)) fail(`이미 서명 키가 있습니다: ${file}\n덮어쓰면 기존 앱이 새 묶음을 받지 못하므로 그대로 둡니다.`);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  fs.writeFileSync(file.replace(/\.pem$/, '.pub.pem'), pub);
  console.log(`개인키: ${file}  (Git 제외 · 반드시 따로 백업)`);
  console.log('아래 공개키를 desktop/update.cjs 의 PUBLIC_KEY 에 넣으세요:\n' + pub);
}

// 커밋 시점의 desktop/*.cjs 를 임시 폴더에 꺼내 그 커밋의 파일 목록·셸 수준·공개키를 쓴다.
function loadDesktopAt(commit) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'kkul-bundle-'));
  try {
    for (const name of ['runtime.cjs', 'update.cjs']) {
      let source;
      try { source = git('show', `${commit}:desktop/${name}`); } catch { fail(`${commit.slice(0, 7)} 에 desktop/${name} 이 없습니다. 업데이트 기능이 들어간 커밋에서만 묶을 수 있습니다.`); }
      fs.writeFileSync(path.join(temp, name), source);
    }
    const runtime = require(path.join(temp, 'runtime.cjs'));
    const update = require(path.join(temp, 'update.cjs'));
    if (!Array.isArray(runtime.RUNTIME_FILES) || !Number.isInteger(runtime.SHELL_API)) fail('이 커밋의 desktop/runtime.cjs 에 RUNTIME_FILES·SHELL_API 가 없습니다.');
    return { runtime, update };
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

function build(ref = 'HEAD') {
  const commit = git('rev-parse', '--verify', `${ref}^{commit}`).toString().trim();
  const { version } = JSON.parse(git('show', `${commit}:package.json`));
  const { runtime, update } = loadDesktopAt(commit);
  if (update.PUBLIC_KEY.includes('REPLACE_ME')) fail('desktop/update.cjs 의 PUBLIC_KEY 가 비어 있습니다. keygen 후 공개키를 넣고 커밋하세요.');
  const files = {};
  for (const file of [...runtime.RUNTIME_FILES, ...runtime.RUNTIME_SEEDS]) {
    const bytes = git('show', `${commit}:${file}`);
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes)) fail(`${file} 이 UTF-8 텍스트가 아닙니다. 엔진 묶음에는 텍스트 파일만 넣을 수 있습니다.`);
    files[file] = text;
  }
  const keyFile = keyPath();
  if (!fs.existsSync(keyFile)) fail(`서명 키가 없습니다: ${keyFile}\n처음이면 node scripts/runtime-bundle.mjs keygen`);
  const data = update.makeBundle({ version, shell: runtime.SHELL_API, commit, files });
  const signature = update.signBundle(data, fs.readFileSync(keyFile));
  update.verifyBundle(data, signature); // 그 커밋의 앱이 가진 공개키로 다시 확인
  const out = path.join(root, 'dist');
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, `runtime-${version}.json`);
  fs.writeFileSync(file, data);
  fs.writeFileSync(file + '.sig', signature);
  const dirty = git('status', '--porcelain', '--', ...runtime.RUNTIME_FILES, 'desktop').toString().trim();
  console.log(`엔진 묶음 ${version} (셸 ${runtime.SHELL_API}, 커밋 ${commit.slice(0, 7)}) · 파일 ${Object.keys(files).length}개 · ${(data.length / 1024).toFixed(0)} KB`);
  console.log(`  ${path.relative(root, file)}\n  ${path.relative(root, file)}.sig`);
  console.log(`  sha256 ${crypto.createHash('sha256').update(data).digest('hex')}`);
  if (dirty && ref === 'HEAD') console.log('참고: 작업 폴더의 커밋되지 않은 변경은 묶음에 들어가지 않았습니다.\n' + dirty);
}

function verify(file) {
  if (!file) fail('사용법: node scripts/runtime-bundle.mjs verify dist/runtime-X.Y.Z.json');
  const { verifyBundle } = require(path.join(root, 'desktop/update.cjs'));
  const bundle = verifyBundle(fs.readFileSync(file), fs.readFileSync(file + '.sig', 'utf8'));
  console.log(`서명 OK · 버전 ${bundle.version} · 셸 ${bundle.shell} · 커밋 ${bundle.commit} · 파일 ${Object.keys(bundle.files).length}개`);
}

const [command, arg] = process.argv.slice(2);
if (command === 'keygen') keygen();
else if (command === 'build') build(arg);
else if (command === 'verify') verify(arg);
else fail('사용법: node scripts/runtime-bundle.mjs keygen | build [ref] | verify <file>');
