const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LOGIN_URL, loginCommand, profileInUse, waitProfileFree } = require('../login-browser.cjs');

test('login command opens the profile without a debugging port', () => {
  const mac = loginCommand('darwin', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/p/booking-browser');
  assert.equal(mac.command, '/usr/bin/open');
  assert.deepEqual(mac.args.slice(0, 4), ['-n', '-a', '/Applications/Google Chrome.app', '--args']);
  const win = loginCommand('win32', 'C:\\Chrome\\chrome.exe', 'C:\\p\\booking-browser');
  assert.equal(win.command, 'C:\\Chrome\\chrome.exe');
  for (const { args } of [mac, win]) {
    assert.ok(args.some(a => a.startsWith('--user-data-dir=') && a.endsWith('booking-browser')));
    assert.equal(args.at(-1), LOGIN_URL);
    assert.ok(!args.some(a => a.includes('remote-debugging')));
  }
});

test('profile is in use only while a live browser holds its lock', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kkul-login-'));
  try {
    assert.equal(profileInUse(dir, 'darwin'), false);
    fs.symlinkSync(`my-host-name-${process.pid}`, path.join(dir, 'SingletonLock'));
    assert.equal(profileInUse(dir, 'darwin'), true);
    assert.equal(profileInUse(dir, 'darwin', () => false), false); // left behind by a crashed browser
    assert.equal(await waitProfileFree(dir, 300, 'darwin'), false);
    fs.unlinkSync(path.join(dir, 'SingletonLock'));
    assert.equal(await waitProfileFree(dir, 300, 'darwin'), true);

    assert.equal(profileInUse(dir, 'win32'), false);
    fs.writeFileSync(path.join(dir, 'lockfile'), '');
    assert.equal(profileInUse(dir, 'win32'), true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
