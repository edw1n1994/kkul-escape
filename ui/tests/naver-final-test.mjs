import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { naverFinalPage } from '../naver-browser.mjs';
import { naverProduct, validateNaverRun, driveNaverFinal, reportNaverFinal } from '../naver.mjs';

/*
 * 네이버 신청서의 최종 '동의하고 결제/예약하기' 게이트 (--final-submit 전용).
 * 가짜 화면은 2026-12 공개 번들 구조를 본떴다: RequestFooter__btn_request + data-click-code="submitbutton.submit",
 * aria-disabled, ChargeList__price_total > __price > __num (원가는 <del>, 현장결제분은 __price_on_site).
 */
const product = naverProduct('843881', '6627331');
const want = { product, date: '2030-09-16', time: '19:20', maxAmount: 70000 };
const REQUEST = product.url + '/request?startDateTime=2030-09-16T19%3A20%3A00%2B09%3A00';

function el(tag, { cls = '', text = '', attrs = {}, kids = [], shown = true, ...extra } = {}) {
  const e = { tagName: tag.toUpperCase(), className: cls, children: kids, parent: null, disabled: false, ...extra,
    get textContent() { return text + kids.map(k => k.textContent).join(''); },
    get innerText() { return this.textContent; },
    getClientRects: () => (shown ? [1] : []),
    getAttribute: n => attrs[n] ?? null,
    closest(sel) {
      for (let p = this; p; p = p.parent) if (sel.split(',').some(s => matches(p, s.trim()))) return p;
      return null;
    },
    querySelectorAll(sel) { return all(this).filter(x => x !== this && sel.split(',').some(s => matches(x, s.trim()))); },
  };
  kids.forEach(k => { k.parent = e; });
  return e;
}
const all = e => [e, ...e.children.flatMap(all)];
function matches(e, s) {
  const cls = String(e.className).split(/\s+/);
  let m;
  const attr = n => (n === 'class' ? e.className : e[n] ?? e.getAttribute(n));
  if ((m = s.match(/^(\w+)?\[([\w-]+)(\*?=)"([^"]+)"\]$/))) return (!m[1] || e.tagName === m[1].toUpperCase()) && attr(m[2]) != null && (m[3] === '=' ? String(attr(m[2])) === m[4] : String(attr(m[2])).includes(m[4]));
  if ((m = s.match(/^\[([\w-]+)\]$/))) return attr(m[1]) != null;
  if ((m = s.match(/^(\w+)?\.([\w-]+)$/))) return (!m[1] || e.tagName === m[1].toUpperCase()) && cls.includes(m[2]);
  if ((m = s.match(/^(\w+)$/))) return e.tagName === m[1].toUpperCase();
  throw Error('unexpected selector ' + s);
}

function page(o = {}) {
  let clicks = 0;
  const caption = o.caption ?? '동의하고 결제하기';
  const mkButton = () => el('button', { cls: 'RequestFooter__btn_request__P31Pn' + (o.disabledClass ? ' RequestFooter__disabled__jWF4Q' : ''), text: caption,
    attrs: { 'data-click-code': 'submitbutton.submit', 'data-tst_submit_click': '1', 'aria-disabled': o.ariaDisabled ? 'true' : 'false' },
    disabled: !!o.unclickable, click() { clicks++; } });
  const buttons = o.twoButtons ? [mkButton(), mkButton()] : o.noButton ? [] : [mkButton()];
  const num = v => el('strong', { cls: 'ChargeList__num__abcde', text: v });
  const price = el('div', { cls: 'ChargeList__price__abcde', kids: [
    ...(o.discount ? [el('del', { cls: 'ChargeList__original_price__abcde', kids: [num('80,000원')] })] : []),
    num(o.price ?? '64,000원') ] });
  const onSite = el('div', { cls: 'ChargeList__price_on_site__abcde', kids: [el('span', { cls: 'ChargeList__price__abcde', kids: [num('20,000원')] })] });
  const total = () => el('div', { cls: 'ChargeList__price_total__abcde', kids: [el('span', { text: '결제 예정 금액' }), ...(o.onSite ? [onSite] : []), price] });
  const totals = o.noPrice ? [] : o.twoTotals ? [total(), total()] : [total()];
  const root = el('div', { kids: [...totals, ...buttons, ...(o.captchaFrame ? [el('iframe', { cls: 'captcha_frame', src: 'https://captcha.naver.com' })] : [])] });
  const storage = new Map();
  const ctx = vm.createContext({ URL, Date, Number, Set,
    sessionStorage: { getItem: k => storage.get(k), setItem: (k, v) => { if (o.storageFailure) throw Error('denied'); storage.set(k, v); } },
    location: { href: o.url || REQUEST },
    document: { title: product.name, body: { innerText: o.bodyText || '예약 신청 ' + product.name }, querySelectorAll: s => root.querySelectorAll(s) } });
  const read = (action, extra = {}) => vm.runInContext(`(${naverFinalPage.toString()})(${JSON.stringify({ ...want, ...extra, action })})`, ctx);
  return { read, clicks: () => clicks };
}

test('최종 게이트: 신청서·금액·버튼이 맞으면 read 는 통과만 하고 누르지 않는다', () => {
  const p = page();
  const r = p.read('read');
  assert.equal(r.ready, true); assert.equal(r.amount, 64000); assert.equal(r.caption, '동의하고 결제하기'); assert.equal(p.clicks(), 0);
});
test('최종 게이트: confirm 은 기록 후 1회만 누르고 두 번째 요청은 거절한다', () => {
  const p = page();
  assert.equal(p.read('confirm').clicked, true);
  const again = p.read('confirm');
  assert.equal(again.ok, false); assert.equal(again.blocked, true); assert.equal(p.clicks(), 1);
});
test('최종 게이트: 원가(<del>)와 현장결제분은 결제 금액에서 뺀다', () => {
  const r = page({ discount: true, onSite: true }).read('read');
  assert.equal(r.ready, true); assert.equal(r.amount, 64000);
});
test("최종 게이트: 무료/현장결제 상품의 '동의하고 예약하기'·'예약 신청하기'는 금액 표시 없이도 누른다", () => {
  for (const caption of ['동의하고 예약하기', '동의하고 예약 신청하기']) {
    const p = page({ caption, noPrice: true });
    assert.equal(p.read('confirm').clicked, true, caption); assert.equal(p.clicks(), 1);
  }
});
for (const [label, o, blocked] of [
  ['다른 주소', { url: 'https://example.com/request' }, true],
  ['startDateTime 없음', { url: product.url + '/request' }, true],
  ['다른 날짜·시간', { url: product.url + '/request?startDateTime=2030-09-17T19:20:00' }, true],
  ['접근 제한 화면', { bodyText: '요청이 너무 많습니다' }, true],
  ['상한 초과', { price: '80,000원' }, true],
  ['금액 영역 2개', { twoTotals: true }, true],
  ['최종 버튼 2개', { twoButtons: true }, true],
  ['지원하지 않는 문구(예약 변경)', { caption: '예약 변경하기' }, true],
  ['필수 입력·약관 미완료(aria-disabled)', { ariaDisabled: true }, false],
  ['비활성 클래스', { disabledClass: true }, false],
  ['클릭 불가(disabled)', { unclickable: true }, false],
  ['최종 버튼 미표시', { noButton: true }, false],
  ['결제 버튼인데 금액 미표시', { noPrice: true }, false],
  ['보안 확인 문구', { bodyText: '자동입력 방지 문자를 입력해 주세요' }, false],
  ['보안 확인 iframe', { captchaFrame: true }, false],
]) test(`최종 게이트: ${label} → 누르지 않는다 (${blocked ? '중단' : '대기'})`, () => {
  const p = page(o);
  const r = p.read('confirm');
  assert.equal(r.ok, false); assert.equal(!!r.blocked, blocked, r.msg); assert.equal(p.clicks(), 0);
});
test('최종 게이트: 상한이 없거나 0 이면 누르지 않는다', () => {
  for (const maxAmount of [0, -1, null, 1.5]) { const p = page(); assert.equal(p.read('confirm', { maxAmount }).ok, false); assert.equal(p.clicks(), 0); }
});
test('최종 게이트: 중복 방지 기록이 실패하면 누르지 않는다', () => {
  const p = page({ storageFailure: true });
  assert.throws(() => p.read('confirm')); assert.equal(p.clicks(), 0);
});

test('실행 인자: --final-submit 은 양수 상한과 신청서 자동 진행이 있어야 한다', () => {
  const args = { zizum: product.business, theme: product.theme, date: '2030-09-16', times: '19:20', finalSubmit: true };
  assert.throws(() => validateNaverRun(args), /상한/);
  assert.throws(() => validateNaverRun({ ...args, finalMax: 70000, autoSubmit: false }), /자동 진행/);
  assert.throws(() => validateNaverRun({ ...args, finalMax: 70000, 'watch-only': true }), /자동 진행/);
  const ok = validateNaverRun({ ...args, finalMax: 70000 });
  assert.equal(ok.finalSubmit, true); assert.equal(ok.finalMax, 70000);
  const cli = validateNaverRun({ zizum: product.business, theme: product.theme, date: '2030-09-16', times: '19:20', 'final-submit': true, 'final-max': '64000' });
  assert.equal(cli.finalSubmit, true); assert.equal(cli.finalMax, 64000);
  assert.equal(validateNaverRun({ ...args, finalSubmit: undefined }).finalSubmit, false);
});

const quiet = () => {};
test('드라이버: 조건이 갖춰질 때까지 기다렸다가 1회만 누른다', async () => {
  const actions = []; let n = 0;
  const r = await driveNaverFinal({ read: async a => { actions.push(a); if (a === 'confirm') return { clicked: true, caption: '동의하고 결제하기' };
    return ++n < 3 ? { ok: false, msg: '필수 입력·약관 동의를 기다립니다' } : { ready: true, caption: '동의하고 결제하기', amount: 64000 }; },
    deadline: Date.now() + 5000, nap: async () => {}, log: quiet });
  assert.equal(r.clicked, true); assert.deepEqual(actions, ['read', 'read', 'read', 'confirm']);
});
test('드라이버: preview 는 게이트만 확인하고 누르지 않는다', async () => {
  const actions = [];
  await driveNaverFinal({ read: async a => { actions.push(a); return { ready: true, caption: '동의하고 예약하기', amount: 0 }; }, deadline: Date.now() + 1000, preview: true, nap: async () => {}, log: quiet });
  assert.deepEqual(actions, ['read']);
});
test('드라이버: 클릭 응답이 불명확해도 다시 누르지 않는다', async () => {
  let confirms = 0;
  await assert.rejects(driveNaverFinal({ read: async a => { if (a === 'confirm') { confirms++; throw Error('navigation'); } return { ready: true, caption: '동의하고 결제하기', amount: 1 }; },
    deadline: Date.now() + 1000, nap: async () => {}, log: quiet }), /다시 클릭하지/);
  assert.equal(confirms, 1);
});
test('드라이버: 중단 사유(blocked)면 바로 멈추고 누르지 않는다', async () => {
  const actions = [];
  await assert.rejects(driveNaverFinal({ read: async a => { actions.push(a); return { blocked: true, msg: '상한을 넘습니다' }; }, deadline: Date.now() + 1000, nap: async () => {}, log: quiet }), /상한/);
  assert.deepEqual(actions, ['read']);
});
test('드라이버: 제한 시간 안에 조건이 안 맞으면 누르지 않고 끝낸다', async () => {
  let t = 0; const actions = [];
  await assert.rejects(driveNaverFinal({ read: async a => { actions.push(a); return { ok: false, msg: '대기' }; }, deadline: 1000, now: () => (t += 300), nap: async () => {}, log: quiet }), /누르지 않았습니다/);
  assert.ok(!actions.includes('confirm'));
});
test('클릭 뒤 결과: 네이버페이 이동 / 예약 완료 화면 / 확인 불가를 구분한다', async () => {
  const lines = [];
  const at = href => reportNaverFinal({ where: async () => href, deadline: Date.now() + 50, nap: async () => {}, log: l => lines.push(l) });
  assert.equal(await at('https://m.pay.naver.com/o/orderStatus/123'), 'pay');
  assert.equal(await at('https://booking.naver.com/my/bookings/987?popup=1'), 'booked');
  let t = 0;
  assert.equal(await reportNaverFinal({ where: async () => REQUEST, deadline: 1000, now: () => (t += 400), nap: async () => {}, log: quiet }), 'unknown');
  assert.match(lines[0], /직접/);
});
