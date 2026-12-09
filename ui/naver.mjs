import fs from 'node:fs';
import { cdp, cdpList, sleep } from './lib.mjs';
import { naverPage, naverLoginRead, naverFinalPage, naverPayPage } from './naver-browser.mjs';

const validTime = t => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
export function validNaverDate(date) {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
}
export function parseNaverProduct(entry) {
  const url = new URL(entry.url);
  const match = url.pathname.match(/^\/booking\/12\/bizes\/(\d+)\/items\/(\d+)\/?$/);
  if (url.protocol !== 'https:' || url.hostname !== 'booking.naver.com' || url.username || url.password || url.port || !match) throw new Error('네이버 예약 유형 12의 상품 URL을 입력하세요');
  if (typeof entry.name !== 'string' || !entry.name.trim() || !Array.isArray(entry.times) || !entry.times.length || !entry.times.every(validTime)) throw new Error('네이버 상품명과 HH:MM 시간표가 필요합니다');
  const timesByWeekday = entry.timesByWeekday || {};
  for (const [day, times] of Object.entries(timesByWeekday)) {
    if (!/^[0-6]$/.test(day) || !Array.isArray(times) || !times.every(validTime)) throw new Error('요일별 시간표가 잘못되었습니다');
  }
  const leadDays = entry.leadDays, openTime = entry.openTime;
  if (!Number.isInteger(leadDays) || leadDays < 0 || leadDays > 365 || !validTime(openTime)) throw new Error('상품별 오픈 시각과 일수 설정이 필요합니다');
  return { name: entry.name.trim(), branch: String(entry.branch || '네이버 예약'), url: url.origin + url.pathname.replace(/\/$/, ''), business: match[1], theme: match[2], info: match[2], times: [...new Set(entry.times)].sort(), timesByWeekday, leadDays, openTime };
}
export function naverProducts() {
  const entries = JSON.parse(fs.readFileSync(new URL('./naver-products.json', import.meta.url), 'utf8'));
  if (!Array.isArray(entries)) throw new Error('naver-products.json은 상품 배열이어야 합니다');
  const products = entries.map(parseNaverProduct);
  if (new Set(products.map(p => p.url)).size !== products.length) throw new Error('중복 네이버 상품입니다');
  return products;
}
export function naverProduct(business, theme) {
  const product = naverProducts().find(p => p.business === String(business) && p.theme === String(theme));
  if (!product) throw new Error('등록되지 않은 네이버 상품입니다');
  return product;
}
export const naverToday = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
export function naverTimes(product, date) {
  if (!validNaverDate(date)) throw new Error('올바른 날짜를 선택하세요');
  return product.timesByWeekday[new Date(date).getUTCDay()] || product.times;
}
export function naverPreview(business, theme, date) {
  const product = naverProduct(business, theme);
  return { ok: true, preview: true, slots: naverTimes(product, date).map(time => ({ num: '시간표 참고', time, open: false })), msg: '요일별 참고 시간표입니다. 실제 회차와 예약 가능 여부는 실행 시 네이버 화면에서 확인합니다.' };
}
export function naverOpenInfo(business, theme, date, now = Date.now()) {
  const product = naverProduct(business, theme);
  if (!validNaverDate(date)) throw new Error('올바른 날짜를 선택하세요');
  const openDate = new Date(Date.parse(date) - product.leadDays * 86400000).toISOString().slice(0, 10);
  const openAt = `${openDate}T${product.openTime}:00+09:00`;
  return { ok: true, branch: product.branch, openTime: product.openTime, openDate, openAt, leadDays: product.leadDays,
    openTimeSource: '등록 시간표 (실제 오픈은 네이버 화면에서 확인)', leadSource: '등록된 예약 창 기준', msUntil: Date.parse(openAt) - now, past: Date.parse(openAt) <= now };
}
export function validateNaverRun(args) {
  const product = naverProduct(args.zizum, args.theme);
  const date = String(args.date || ''), time = String(args.times || '');
  const times = naverTimes(product, date);
  if (!args.dry && !times.includes(time)) throw new Error('목표 날짜의 시간대를 하나 선택하세요');
  if (!args.dry && date < naverToday()) throw new Error('지난 날짜에는 예약할 수 없습니다');
  const givenOpenAt = args['open-at'] || args.openAt;
  const openAt = givenOpenAt ? Date.parse(String(givenOpenAt)) : Date.parse(naverOpenInfo(args.zizum, args.theme, date).openAt);
  if (!Number.isFinite(openAt)) throw new Error('오픈 시각이 올바르지 않습니다');
  // Final '동의하고 결제/예약하기' — opt-in only, and only with a positive amount cap.
  const finalSubmit = args.finalSubmit === true || args['final-submit'] === true;
  const finalPreview = args['final-preview'] === true;
  const finalMax = Number(args.finalMax ?? args['final-max']);
  if ((finalSubmit || finalPreview) && (!Number.isSafeInteger(finalMax) || finalMax <= 0)) throw new Error('최종 버튼 결제 금액 상한을 원 단위로 입력하세요');
  if ((finalSubmit || finalPreview) && (args.autoSubmit === false || args['no-auto-submit'] || args['watch-only'] || args.watchOnly)) throw new Error('최종 버튼 자동 클릭은 신청서 자동 진행을 켠 경우에만 사용할 수 있습니다');
  return { product, date, time, openAt, finalSubmit, finalPreview, finalMax };
}
function productUrl(product, date) {
  const url = new URL(product.url);
  url.searchParams.set('tab', 'book');
  if (date) url.searchParams.set('startDateTime', date + 'T00:00:00+09:00');
  return url.href;
}
async function timed(promise, ms = 6000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('브라우저 응답 시간 초과')), ms); })]); }
  finally { clearTimeout(timer); }
}
export async function openNaver(port, product, date) {
  const base = `http://127.0.0.1:${Number(port)}`;
  const tab = await fetch(base + '/json/new?about%3Ablank', { method: 'PUT', signal: AbortSignal.timeout(4000) }).then(r => r.json());
  if (!tab.webSocketDebuggerUrl) throw new Error('네이버 예약 탭을 만들지 못했습니다');
  const c = cdp(tab.webSocketDebuggerUrl);
  try { await timed(c.ready); await timed(c.send('Page.navigate', { url: productUrl(product, date) })); await timed(c.send('Page.bringToFront')); }
  finally { c.ws.close(); }
  return tab;
}
async function readTab(port, business, theme, fn) {
  const list = await cdpList(port);
  if (!list) return { ok: false, loggedIn: null, msg: '예약용 브라우저 연결 없음' };
  const products = business && theme ? [naverProduct(business, theme)] : naverProducts();
  const tab = list.find(t => t.type === 'page' && products.some(p => {
    try { const u = new URL(t.url); return u.origin === new URL(p.url).origin && [new URL(p.url).pathname, new URL(p.url).pathname + '/request'].includes(u.pathname); } catch { return false; }
  }));
  if (!tab) return { ok: false, loggedIn: null, msg: '네이버 예약창을 열고 로그인해 주세요' };
  const c = cdp(tab.webSocketDebuggerUrl);
  try { await timed(c.ready); return await timed(fn(c)); } finally { c.ws.close(); }
}
export async function naverLogin(port, business, theme) {
  return readTab(port, business, theme, c => c.evaluate(`(${naverLoginRead.toString()})()`));
}
export async function naverStatus(port, business, theme, date, time) {
  const product = naverProduct(business, theme);
  return readTab(port, business, theme, c => c.evaluate(`(${naverPage.toString()})(${JSON.stringify({ product, date, time })})`));
}

// Injected transport makes the real scheduler testable without a live reservation.
export async function driveNaver({ read, refresh, focus, deadline, auto = true, now = Date.now, nap = sleep, log = console.log, requestMessage = '[HANDOFF] 네이버 신청서 도착 — 브라우저에서 최종 확인·결제를 진행하세요' }) {
  let refreshedAt = now(), lastMsg = '', nextClicked = false;
  while (now() < deadline) {
    const state = await read('read');
    if (state?.blocked) throw new Error(state.msg);
    if (state?.request) { log(requestMessage); return 'request'; }
    if (state?.nextRequested) nextClicked = true;
    if (nextClicked) { await nap(100); continue; } // Never refresh/retry after the next request.
    if (now() - refreshedAt >= 10000) { await refresh(); refreshedAt = now(); await nap(500); continue; }
    if (!state?.loaded) {
      if (state?.msg !== lastMsg) { log('[POLL] ' + (state?.msg || '달력 로딩 대기')); lastMsg = state?.msg; }
      await read('date'); // Reversible selection: click, then verify on the next iteration (hydration).
      await nap(100); continue;
    }
    const slot = state.slots.find(s => s.time === state.wantTime);
    if (!slot?.open) { await nap(200); continue; }
    if (!auto) { await focus(); log('[HANDOFF] 목표 회차가 열렸습니다. 브라우저에서 진행하세요'); return 'manual'; }
    if (!state.loggedIn) throw new Error('네이버 로그인이 필요합니다. 예약창에서 로그인 후 다시 실행하세요');
    if (!slot.selected) { await read('time'); await nap(70); continue; }
    const result = await read('next');
    if (result?.blocked) throw new Error(result.msg);
    if (result?.clicked || result?.uncertain) { nextClicked = true; log('[NEXT] 다음 1회 클릭 — 신청서 도착 확인 중'); await focus(); }
    await nap(100);
  }
  throw new Error(nextClicked ? '신청서 이동을 확인하지 못했습니다. 중복 클릭하지 않고 종료합니다. 브라우저를 확인하세요.' : '대기 시간 안에 목표 회차가 열리지 않았습니다');
}
export async function runNaver(args) {
  const { product, date, time, openAt, finalSubmit, finalPreview, finalMax } = validateNaverRun(args);
  if (args.dry) { console.log('[PREVIEW] ' + JSON.stringify(naverPreview(args.zizum, args.theme, date))); return; }
  const port = Number(args.port || process.env.CDP_PORT || 9222);
  const waitMs = Math.min(600, Math.max(10, Number(args.deadline) || 60)) * 1000;
  console.log(`[RUN] 네이버 ${product.name} ${date} ${time} / 오픈 ${new Date(openAt).toISOString()}`);
  const tab = await openNaver(port, product, date);
  const c = cdp(tab.webSocketDebuggerUrl);
  const read = action => timed(c.evaluate(`(${naverPage.toString()})(${JSON.stringify({ product, date, time, action })})`));
  const refresh = () => timed(c.send('Page.navigate', { url: productUrl(product, date) }));
  try {
    await timed(c.ready);
    console.log('[READY] 네이버 예약 탭을 열었습니다. 네이버 로그인 상태를 확인하세요.');
    let lastMinute;
    while (Date.now() < openAt) {
      const minute = Math.ceil((openAt - Date.now()) / 60000);
      if (lastMinute !== minute) { console.log(`[WAIT] 오픈까지 약 ${minute}분`); lastMinute = minute; }
      await sleep(Math.min(1000, openAt - Date.now()));
    }
    await refresh();
    const arrival = await driveNaver({ read: async action => {
      try { return await read(action); } catch (e) {
        if (/context|navigat|Cannot find/i.test(e.message)) return { ok: false, uncertain: action === 'next', msg: '화면 전환 중' };
        throw e;
      }
    }, refresh, focus: () => timed(c.send('Page.bringToFront')), deadline: Date.now() + waitMs,
      requestMessage: finalSubmit || finalPreview ? '[READY] 신청서 도착 — 최종 버튼 조건 확인 중' : undefined,
      auto: !args['no-auto-submit'] && !args['watch-only'] && !args['submit-preview'] });
    if ((finalSubmit || finalPreview) && arrival === 'request' && !args['submit-preview']) {
      await timed(c.send('Page.bringToFront'));
      const result = await driveNaverFinal({
        read: action => timed(c.evaluate(`(${naverFinalPage.toString()})(${JSON.stringify({ product, date, time, maxAmount: finalMax, action })})`)),
        deadline: Date.now() + FINAL_WAIT_MS, preview: !finalSubmit,
      });
      const where = () => timed(c.evaluate('location.href'), 3000);
      const landed = result?.clicked ? await reportNaverFinal({ where, deadline: Date.now() + 15000, payNext: finalSubmit }) : null;
      // Same opt-in and amount cap: press the Naver Pay order's 'N원 결제하기' once. Password/auth stays with the user.
      if (landed === 'pay' && finalSubmit) {
        await timed(c.send('Page.bringToFront'));
        let paid;
        try {
          paid = await driveNaverFinal({
            read: action => timed(c.evaluate(`(${naverPayPage.toString()})(${JSON.stringify({ product, maxAmount: finalMax, action })})`)),
            deadline: Date.now() + PAY_WAIT_MS, tag: 'PAY', what: '결제하기 버튼', checked: '상품·판매자·금액 확인됨',
          });
        } catch (e) {
          throw new Error(`예약 신청은 접수됐지만 결제하기는 누르지 않았습니다 — ${e.message} 결제를 직접 진행하세요(결제하지 않으면 예약이 취소될 수 있습니다).`);
        }
        if (paid?.clicked) await reportNaverPay({ where, deadline: Date.now() + 20000 });
      }
    }

  } finally { c.ws.close(); }
}

// Time on the request page for the user to finish required fields / agreements / a captcha before giving up.
const FINAL_WAIT_MS = 180000;
// Time on the Naver Pay order page (it loads slowly and the user may still have to pick a payment method).
const PAY_WAIT_MS = 90000;
// There is no refresh/retry after dispatching the final click, including transport errors.
// The same driver runs the Naver Pay '결제하기' step (tag PAY) — one click, never retried.
export async function driveNaverFinal({ read, deadline, preview = false, now = Date.now, nap = sleep, log = console.log, tag = 'FINAL', what = '최종 버튼', checked = '상품/일시 확인됨' }) {
  let lastMsg = '';
  while (now() < deadline) {
    const state = await read('read');
    if (state?.blocked) throw new Error(state.msg);
    if (!state?.ready) {
      if (state?.msg && state.msg !== lastMsg) { log(`[${tag}] ` + state.msg); lastMsg = state.msg; }
      await nap(200); continue;
    }
    const money = state.amount ? state.amount.toLocaleString('ko-KR') + '원' : '결제 금액 없음';
    log(`[PAYCHECK] '${state.caption}' · ${money} · ${checked}`);
    if (preview) { log(`[PREVIEW] ${what} '${state.caption}' 게이트 통과 — 아무것도 누르지 않았습니다`); return state; }
    let result;
    try { result = await read('confirm'); }
    catch { throw new Error(`${what}을 누른 뒤 응답이 불명확합니다. 다시 클릭하지 않고 브라우저에서 확인하세요.`); }
    if (!result?.clicked) throw new Error(result?.msg || `${what} 확인 중 상태가 변경되어 중단했습니다.`);
    log(`[${tag}] '${result.caption}' 1회 클릭 — 다시 누르지 않습니다`);
    return result;
  }
  throw new Error(`${what} 조건이 제한 시간 안에 갖춰지지 않아 누르지 않았습니다. 브라우저에서 직접 진행하세요.`);
}
/** Where did the click lead? Only reads the tab URL; never clicks again. */
export async function reportNaverFinal({ where, deadline, payNext = false, now = Date.now, nap = sleep, log = console.log }) {
  while (now() < deadline) {
    let href = '';
    try { href = String(await where()); } catch { await nap(500); continue; }
    let u; try { u = new URL(href); } catch { await nap(500); continue; }
    if (/(^|\.)pay\.naver\.com$/.test(u.hostname) || /order|payment/i.test(u.pathname) && u.hostname !== 'booking.naver.com') {
      log(payNext ? '[PAYPAGE] 네이버페이 결제 화면으로 이동했습니다 — 결제하기 버튼 조건 확인 중'
        : '[RESULT] 네이버페이 결제 화면으로 이동했습니다 — 결제(인증·비밀번호)는 직접 진행하세요. 결제하지 않으면 예약이 취소될 수 있습니다');
      return 'pay';
    }
    if (u.hostname === 'booking.naver.com' && /\/my\/bookings\//.test(u.pathname)) {
      log('[RESULT] 네이버 예약 완료 화면으로 이동했습니다 — 예약 상태(확정/신청)를 브라우저에서 확인하세요');
      return 'booked';
    }
    await nap(500);
  }
  log('[RESULT] 클릭 후 화면 이동을 확인하지 못했습니다 — 다시 누르지 않습니다. 브라우저에서 예약 결과를 확인하세요');
  return 'unknown';
}
/** After '결제하기': only watch the tab URL. Naver Pay password / authentication is always the user's. */
export async function reportNaverPay({ where, deadline, now = Date.now, nap = sleep, log = console.log }) {
  while (now() < deadline) {
    let u; try { u = new URL(String(await where())); } catch { await nap(500); continue; }
    if (!(u.hostname === 'orders.pay.naver.com' && u.pathname.startsWith('/order/checkout/'))) {
      log(`[RESULT] 결제 처리 화면(${u.hostname}${u.pathname.replace(/\/[A-Za-z0-9_-]{16,}/g, '/…')})으로 이동했습니다 — 결제·예약 결과를 브라우저에서 확인하세요`);
      return 'moved';
    }
    await nap(500);
  }
  log('[RESULT] 결제하기를 1회 눌렀습니다 — 네이버페이 비밀번호·인증 창이 떴다면 직접 진행하세요. 다시 누르지 않습니다');
  return 'auth';
}
