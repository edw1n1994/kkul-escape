import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { naverPayPage } from '../naver-browser.mjs';
import { naverProduct, driveNaverFinal, reportNaverFinal, reportNaverPay } from '../naver.mjs';

/*
 * 네이버페이 주문서 'N원 결제하기' 게이트 (--final-submit 이 켜졌을 때 신청서 다음 단계).
 * 가짜 화면은 2026-12-08 실주문서(orders.pay.naver.com/order/checkout/easybooking/<id>) 구조를 본떴다:
 * ProductSummary_name · Merchant_highlight · ProductPrice_desc-total · button[data-nlog-area="order_pay_button"]
 * (숫자 롤링은 aria-hidden, 실제 금액은 .blind) · input[name="payment"] 라디오.
 */
const product = naverProduct('843881', '6627331');
const ORDER = 'https://orders.pay.naver.com/order/checkout/easybooking/dd94c599-82b3-3436-a0d5-4aaeed72cc7a';

function el(tag, { cls = '', text = '', attrs = {}, kids = [], shown = true, ...extra } = {}) {
  const e = { tagName: tag.toUpperCase(), className: cls, children: kids, parent: null, disabled: false, checked: false, attrs, text, shown, ...extra,
    get textContent() { return this.text + this.children.map(k => k.textContent).join(''); },
    get innerText() { return this.textContent; },
    getClientRects() { return this.shown ? [1] : []; },
    getAttribute(n) { return this.attrs[n] ?? null; },
    querySelectorAll(sel) { return all(this).filter(x => x !== this && sel.split(',').some(s => matches(x, s.trim()))); },
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(k => k !== this); },
    cloneNode() { return el(tag, { cls, text, attrs, shown, kids: this.children.map(k => k.cloneNode(true)) }); },
  };
  kids.forEach(k => { k.parent = e; });
  return e;
}
const all = e => [e, ...e.children.flatMap(all)];
function matches(e, s) {
  let m;
  const attr = n => (n === 'class' ? e.className : n === 'name' ? e.attrs.name ?? null : e.getAttribute(n));
  if ((m = s.match(/^(\w+)?\[([\w-]+)(\*?=)"([^"]+)"\]$/))) return (!m[1] || e.tagName === m[1].toUpperCase()) && attr(m[2]) != null && (m[3] === '=' ? String(attr(m[2])) === m[4] : String(attr(m[2])).includes(m[4]));
  throw Error('unexpected selector ' + s);
}

function page(o = {}) {
  let clicks = 0;
  const amount = o.button ?? '64000';
  const digits = el('span', { cls: 'Counter_area-counter__pfosB', attrs: { 'aria-hidden': 'true' }, text: '01234567890123456789' });
  const mkButton = () => el('button', { cls: 'SubmitButton_button-pay__vMblX' + (o.disabledClass ? ' SubmitButton_disabled__x1' : ''),
    attrs: { 'data-nlog-area': 'order_pay_button', type: 'button', ...(o.ariaDisabled ? { 'aria-disabled': 'true' } : {}) },
    disabled: !!o.unclickable, click() { clicks++; },
    kids: [el('span', { cls: 'Counter_article__vXB8l', kids: [digits, el('span', { kids: [el('span', { cls: 'blind', text: amount })] })] }), el('span', { text: o.caption ?? '원 결제하기' })] });
  const buttons = o.twoButtons ? [mkButton(), mkButton()] : o.noButton ? [] : [mkButton()];
  const kids = [
    el('strong', { cls: 'ProductSummary_text-count__1fSrv', text: o.count ?? '총 1건' }),
    ...(o.noName ? [] : [el('span', { cls: 'ProductSummary_name__7_Rhh', text: o.name ?? '바야흐로,여름이었다.' })]),
    ...(o.noTotal ? [] : [el('dd', { cls: 'ProductPrice_desc-total__AxQkj', text: o.total ?? '64,000원' })]),
    el('span', { cls: 'Merchant_highlight__Perjq', text: o.merchant ?? '드림이스케이프' }),
    el('input', { attrs: { name: 'payment', type: 'radio' }, checked: o.noMethod ? false : true }),
    ...buttons,
  ];
  const root = el('div', { kids });
  const storage = new Map();
  const ctx = vm.createContext({ URL, Number, Set,
    sessionStorage: { getItem: k => storage.get(k), setItem: (k, v) => { if (o.storageFailure) throw Error('denied'); storage.set(k, v); } },
    location: { href: o.url || ORDER },
    document: { body: { innerText: o.bodyText || '네이버페이 결제하기' }, querySelectorAll: s => root.querySelectorAll(s) } });
  const read = (action, extra = {}) => vm.runInContext(`(${naverPayPage.toString()})(${JSON.stringify({ product, maxAmount: 70000, ...extra, action })})`, ctx);
  return { read, clicks: () => clicks };
}

test('결제 게이트: 상품·판매자·금액이 맞으면 read 는 통과만 하고 누르지 않는다', () => {
  const p = page();
  const r = p.read('read');
  assert.equal(r.ready, true); assert.equal(r.caption, '64000원 결제하기'); assert.equal(r.amount, 64000); assert.equal(r.total, 64000);
  assert.equal(p.clicks(), 0);
});
test('결제 게이트: confirm 은 기록 후 1회만 누르고 두 번째 요청은 거절한다', () => {
  const p = page();
  assert.equal(p.read('confirm').clicked, true);
  const again = p.read('confirm');
  assert.equal(again.ok, false); assert.equal(again.blocked, true); assert.equal(p.clicks(), 1);
});
test('결제 게이트: 포인트로 버튼 금액이 총액보다 작으면 통과, 크면 멈춘다', () => {
  assert.equal(page({ button: '11009' }).read('read').ready, true);
  assert.equal(page({ button: '90000' }).read('read').blocked, true);
});
for (const [label, o, extra, blocked] of [
  ['다른 주소', { url: 'https://pay.naver.com/other' }, {}, true],
  ['다른 상품', { name: 'ALLTHEBOX PARADISE' }, {}, true],
  ['여러 건 주문', { count: '총 2건' }, {}, true],
  ['다른 판매자', { merchant: '다른이스케이프' }, {}, true],
  ['상한 초과', { total: '80,000원', button: '80000' }, {}, true],
  ['상한 없음', {}, { maxAmount: 0 }, true],
  ['버튼 2개', { twoButtons: true }, {}, true],
  ['다른 버튼 문구', { caption: '원 충전하기' }, {}, true],
  ['접근 제한 화면', { bodyText: '요청이 너무 많습니다' }, {}, true],
  ['중복 방지 기록 실패(예외)', { storageFailure: true }, {}, true],
  ['상품명 로딩 전', { noName: true }, {}, false],
  ['총액 로딩 전', { noTotal: true }, {}, false],
  ['버튼 로딩 전', { noButton: true }, {}, false],
  ['비활성 버튼', { ariaDisabled: true }, {}, false],
  ['disabled 클래스', { disabledClass: true }, {}, false],
  ['결제수단 미선택', { noMethod: true }, {}, false],
]) {
  test(`결제 게이트: ${label} → ${blocked ? '중단' : '대기'}, 누르지 않음`, () => {
    const p = page(o);
    if (o.storageFailure) { assert.throws(() => p.read('confirm', extra)); assert.equal(p.clicks(), 0); return; }
    const r = p.read('confirm', extra);
    assert.equal(r.ok, false); assert.equal(!!r.blocked, blocked); assert.equal(p.clicks(), 0);
  });
}
test('결제 드라이버: PAY 단계는 조건을 기다렸다가 1회만 누르고 결제하기 문구로 기록한다', async () => {
  const logs = []; let reads = 0, confirms = 0;
  const read = async action => {
    if (action === 'confirm') { confirms++; return { clicked: true, caption: '64000원 결제하기' }; }
    return ++reads < 3 ? { ok: false, msg: '결제수단 선택을 기다립니다' } : { ok: true, ready: true, caption: '64000원 결제하기', amount: 64000 };
  };
  const r = await driveNaverFinal({ read, deadline: Infinity, nap: async () => {}, log: m => logs.push(m), tag: 'PAY', what: '결제하기 버튼', checked: '상품·판매자·금액 확인됨' });
  assert.equal(r.clicked, true); assert.equal(confirms, 1);
  assert.deepEqual(logs, ['[PAY] 결제수단 선택을 기다립니다', "[PAYCHECK] '64000원 결제하기' · 64,000원 · 상품·판매자·금액 확인됨", "[PAY] '64000원 결제하기' 1회 클릭 — 다시 누르지 않습니다"]);
});
test('결제 드라이버: 클릭 응답이 불명확해도 다시 누르지 않는다', async () => {
  let confirms = 0;
  const read = async action => { if (action === 'confirm') { confirms++; throw Error('ctx destroyed'); } return { ok: true, ready: true, caption: '64000원 결제하기', amount: 64000 }; };
  await assert.rejects(driveNaverFinal({ read, deadline: Infinity, nap: async () => {}, log: () => {}, what: '결제하기 버튼' }), /결제하기 버튼을 누른 뒤 응답이 불명확/);
  assert.equal(confirms, 1);
});
test('신청서 클릭 뒤: 결제까지 자동이면 네이버페이 도착을 [PAYPAGE] 로 알린다', async () => {
  const logs = [];
  assert.equal(await reportNaverFinal({ where: async () => ORDER, deadline: Infinity, payNext: true, nap: async () => {}, log: m => logs.push(m) }), 'pay');
  assert.match(logs[0], /^\[PAYPAGE\]/);
});
test('결제 클릭 뒤: 화면 이동 / 인증 대기를 구분하고 주문 id 는 로그에 남기지 않는다', async () => {
  const logs = [];
  assert.equal(await reportNaverPay({ where: async () => 'https://orders.pay.naver.com/order/result/dd94c599-82b3-3436-a0d5-4aaeed72cc7a', deadline: Infinity, nap: async () => {}, log: m => logs.push(m) }), 'moved');
  assert.match(logs[0], /^\[RESULT\] 결제 처리 화면\(orders\.pay\.naver\.com\/order\/result\/…\)/);
  let t = 0;
  assert.equal(await reportNaverPay({ where: async () => ORDER, deadline: 3, now: () => t++, nap: async () => {}, log: m => logs.push(m) }), 'auth');
  assert.match(logs[1], /비밀번호·인증/);
});
