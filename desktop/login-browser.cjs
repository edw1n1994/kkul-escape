// Opens the booking profile as an ordinary browser (no remote debugging) so the user can sign in to Google by hand.
// Google refuses some sign-ins in a browser that is being controlled; the same profile opened normally is not refused.
const fs = require('node:fs');
const path = require('node:path');

const LOGIN_URL = 'https://accounts.google.com/';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function loginCommand(platform, binary, profile) {
  const args = [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', LOGIN_URL];
  return platform === 'darwin'
    ? { command: '/usr/bin/open', args: ['-n', '-a', binary.split('/Contents/')[0], '--args', ...args] }
    : { command: binary, args };
}

function processAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

// macOS/Linux: SingletonLock is a link to "<host>-<pid>"; a link left by a crashed browser does not count.
// Windows: the browser keeps "lockfile" in the profile while it runs.
function profileInUse(profile, platform = process.platform, alive = processAlive) {
  if (platform === 'win32') return fs.existsSync(path.join(profile, 'lockfile'));
  try {
    const pid = Number(fs.readlinkSync(path.join(profile, 'SingletonLock')).split('-').pop());
    return Number.isInteger(pid) && pid > 0 ? alive(pid) : true;
  } catch { return false; }
}

async function waitProfileFree(profile, ms = 15000, platform = process.platform) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!profileInUse(profile, platform)) return true;
    await pause(250);
  }
  return !profileInUse(profile, platform);
}

// Asks the booking browser to quit through its own debugging connection.
async function closeBrowser(port) {
  const info = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) }).then(r => r.json());
  const ws = new WebSocket(info.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { try { ws.close(); } catch {} reject(new Error('예약용 브라우저가 종료 요청에 응답하지 않습니다.')); }, 5000);
    const done = () => { clearTimeout(timer); resolve(); };
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
    ws.onmessage = done;
    ws.onclose = done;
    ws.onerror = done; // The connection drops as the browser quits.
  });
  try { ws.close(); } catch {}
}

module.exports = { LOGIN_URL, loginCommand, profileInUse, waitProfileFree, closeBrowser };
