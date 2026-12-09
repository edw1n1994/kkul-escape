export function naverLoginRead() {
  const buttons = [...document.querySelectorAll('a,button')].filter(e => e.getClientRects().length);
  const loggedIn = buttons.some(e => e.textContent.trim() === '로그아웃') ? true
    : buttons.some(e => e.textContent.trim() === '로그인') ? false : null;
  return { ok: true, loggedIn, msg: loggedIn === true ? '네이버 로그인 확인됨' : loggedIn === false ? '네이버에서 로그인해 주세요' : '로그인 상태 확인 중' };
}
/** Only the normal visible Naver calendar/time/next controls are used. No booking API replay. */
export function naverPage({ product, date, time, action = 'read' }) {
  const fail = msg => ({ ok: false, msg });
  const url = new URL(location.href);
  const itemPath = new URL(product.url).pathname;
  if (url.hostname !== 'booking.naver.com' || ![itemPath, itemPath + '/request'].includes(url.pathname.replace(/\/$/, ''))) return { ...fail('목표 네이버 상품 페이지가 아닙니다'), blocked: url.hostname !== 'booking.naver.com' };
  if (url.pathname === itemPath + '/request') {
    const selected = url.searchParams.get('startDateTime');
    if (date && time && selected && (selected.slice(0, 10) !== date || selected.slice(11, 16) !== time)) return { ...fail('신청서 날짜/시간 불일치'), blocked: true };
    return { ok: true, request: true, msg: '신청서 도착 — 최종 확인·결제는 직접 진행하세요' };
  }
  const visible = e => !!e?.getClientRects().length;
  // 2026-12: Naver moved to CSS modules (MonthCalendar__unselectable__yGwZ+, aria-pressed). Match classes by their
  // local name, anchor on data-click-code, and keep the 2026-09 plain class names as a fallback.
  const hasClass = (e, name) => String(e?.className ?? '').split(/\s+/).some(c => c === name || c.split('__')[1] === name);
  const pressed = e => e.getAttribute('aria-selected') === 'true' || e.getAttribute('aria-pressed') === 'true' || hasClass(e, 'selected');
  const text = document.body?.innerText || '';
  if (/접속이 지연|요청이 너무 많|비정상적인 접근|잠시 후 다시/.test(text)) return { ...fail('네이버 요청 제한/오류 화면 — 자동 재시도 중단'), blocked: true };
  const login = [...document.querySelectorAll('a,button')].some(e => visible(e) && e.textContent.trim() === '로그아웃');
  if (/자동입력방지|로봇이 아닙니다|본인인증을 진행|보안 확인을 완료/.test(text)) return { ...fail('추가 인증을 직접 완료하세요'), blocked: true };
  const title = document.title;
  const normalize = s => String(s).replace(/[\s,.]/g, '');
  if (!normalize(title).includes(normalize(product.name))) return fail('상품명 확인 중');
  const calendar = [...document.querySelectorAll('.calendar_month,[class*="MonthCalendar__root"]')].find(visible);
  const month = calendar?.querySelector('.calendar_title,[class*="MonthCalendar__calendar_title"]')?.textContent.match(/(\d{4})\.(\d{1,2})/);
  if (!month) return fail('네이버 달력을 찾지 못했습니다');
  const monthKey = month[1] + '-' + month[2].padStart(2, '0');
  const first = Date.UTC(Number(month[1]), Number(month[2]) - 1, 1);
  const start = first - new Date(first).getUTCDay() * 86400000;
  const days = [...calendar.querySelectorAll('.calendar_date,[data-click-code="calendar.date"]')].map((button, i) => ({
    button, date: new Date(start + i * 86400000).toISOString().slice(0, 10),
    num: button.querySelector?.('[class*="num"]')?.textContent.trim(),
    enabled: !button.disabled && button.getAttribute('aria-disabled') !== 'true' && !hasClass(button, 'unselectable') && !hasClass(button, 'disabled'),
    selected: pressed(button), soldOut: /매진/.test(button.textContent),
  }));
  // Cells are mapped to dates by position. If the shown day number disagrees, the layout changed: stop.
  if (days.some(d => d.num && /^\d+$/.test(d.num) && Number(d.num) !== Number(d.date.slice(8)))) return { ...fail('네이버 달력 배치가 예상과 다릅니다 — 자동 진행 중단'), blocked: true };
  const selectedDate = days.find(d => d.selected)?.date || '';
  const target = days.find(d => d.date === date);
  const timeOf = label => {
    const m = label.match(/(오전|오후)?\s*(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const hour = m[1] ? Number(m[2]) % 12 + (m[1] === '오후' ? 12 : 0) : Number(m[2]);
    return String(hour).padStart(2, '0') + ':' + m[3];
  };
  const controls = [...document.querySelectorAll('.time_list .btn_time,[data-click-code="calendar.time"] button')].filter(visible).map(button => ({
    button, time: timeOf(button.textContent),
    open: !button.disabled && button.getAttribute('aria-disabled') !== 'true' && !hasClass(button, 'unselectable') && !/매진|마감/.test(button.textContent),
    selected: pressed(button),
  })).filter(row => row.time);
  // Read only already-loaded public schedule data to distinguish a stale previous-date list.
  const cache = window.__APOLLO_CLIENT__?.cache.extract() || window.__APOLLO_STATE__ || {};
  const scheduleEntry = Object.entries(cache.ROOT_QUERY || {}).find(([key, value]) => {
    if (!key.startsWith('schedule(') || !value?.bizItemSchedule?.hourly) return false;
    try { const q = JSON.parse(key.slice(9, -1)).input; return String(q.bizItemId) === String(product.theme) && String(q.businessId) === String(product.business) && q.startDateTime.startsWith(date + 'T') && q.endDateTime.startsWith(date + 'T'); } catch { return false; }
  });
  const header = date ? `${Number(date.slice(5, 7))}. ${Number(date.slice(8, 10))}(` : '';
  // Both locked+selected can coexist before opening. Never use selected alone.
  const loaded = !!target?.enabled && selectedDate === date && !!scheduleEntry && text.includes(header);
  const result = { ok: true, nextRequested: !!window.__NAVER_NEXT_CLICKED, wantTime: time, title, loggedIn: login, date: selectedDate, month: monthKey,
    dateEnabled: !!target?.enabled, soldOut: !!target?.soldOut, loaded, slots: loaded ? controls.map(({ time, open, selected }) => ({ num: time, time, open, selected })) : [],
    msg: target?.soldOut && !target.enabled ? '선택한 날짜는 매진입니다 — 취소분을 기다립니다' : !target?.enabled ? '선택한 날짜가 아직 열리지 않았습니다' : !loaded ? '회차 로딩 대기' : '' };
  if (action === 'date') {
    if (monthKey !== date.slice(0, 7)) {
      const button = calendar.querySelector(monthKey < date.slice(0, 7) ? '[data-click-code="calendar.nextmonth"],.btn_next' : '[data-click-code="calendar.prevmonth"],.btn_prev');
      if (button && !button.disabled && !hasClass(button, 'disabled')) { button.click(); return { ...result, changed: true }; }
      return { ...result, changed: false };
    }
    if (target?.enabled && !loaded) { target.button.click(); return { ...result, changed: true }; }
    return { ...result, changed: false };
  }
  if (action === 'time' || action === 'next') {
    if (!loaded) return fail('목표 날짜/회차 로딩 미완료');
    const matches = controls.filter(row => row.time === time && row.open);
    if (matches.length !== 1) return fail('목표 회차가 매진되었거나 버튼이 모호합니다');
    if (action === 'time') { matches[0].button.click(); return { ...result, clicked: true }; }
    if (!matches[0].selected) return fail('선택한 회차 불일치');
    if (!login) return fail('네이버 로그인 확인 필요');
    if (window.__NAVER_NEXT_CLICKED) return fail('이미 다음 단계로 이동 요청함');
    const buttons = [...document.querySelectorAll('[data-click-code="nextbuttonview.request"]')].filter(visible);
    if (buttons.length !== 1 || buttons[0].disabled || /disabled/i.test(buttons[0].className) || buttons[0].getAttribute('aria-disabled') === 'true' || buttons[0].textContent.trim() !== '다음') return fail('다음 버튼 확인 필요');
    window.__NAVER_NEXT_CLICKED = true;
    buttons[0].click();
    return { ...result, clicked: true, msg: '다음 1회 클릭 — 최종 예약 확인·결제는 브라우저에서 진행하세요' };
  }
  return result;
}

/**
 * Final '동의하고 결제하기/예약하기' on the request page — opt-in (--final-submit) and clicked at most once.
 * 2026-12 request page (public bundle): the button is RequestFooter `btn_request` with data-click-code
 * "submitbutton.submit" and data-tst_submit_click; aria-disabled is true until required fields/agreements are done.
 * A click submits the booking. Paid items then move to Naver Pay, where payment still needs the user's own
 * authentication; free/onsite items are booked (or requested) right away. The payment method is never touched here.
 */
export function naverFinalPage({ product, date, time, maxAmount, action = 'read' }) {
  // Kept inside: this function is serialized and evaluated in the page.
  const CAPTIONS = ['동의하고 결제하기', '동의하고 예약금 결제하기', '동의하고 예약하기', '동의하고 예약 신청하기'];
  const fail = (msg, blocked = false) => ({ ok: false, msg, blocked });
  const visible = e => !!e?.getClientRects().length;
  const local = c => c.includes('__') ? c.split('__')[1] : c;
  const hasClass = (e, name) => String(e?.className ?? '').split(/\s+/).some(c => local(c) === name);
  const url = new URL(location.href), item = new URL(product.url);
  if (url.origin !== item.origin || url.pathname.replace(/\/$/, '') !== item.pathname + '/request') return fail('목표 신청서가 아닙니다. 브라우저에서 예약 결과를 확인하세요.', true);
  const stamp = url.searchParams.get('startDateTime');
  if (!stamp) return fail('신청서의 예약 일시를 확인할 수 없습니다.', true);
  const wallTime = /(?:Z|[+-]\d\d:\d\d)$/.test(stamp)
    ? new Date(Date.parse(stamp) + 9 * 3600000).toISOString().slice(0, 16) : stamp.slice(0, 16);
  if (wallTime !== date + 'T' + time) return fail('신청서 날짜·시간이 목표와 다릅니다.', true);
  const body = document.body?.innerText || '';
  if (/접속이 지연|요청이 너무 많|비정상적인 접근/.test(body)) return fail('네이버 접근 제한 화면입니다. 직접 확인해 주세요.', true);
  // Captcha / identity checks are the user's job: wait while they finish it, never solve or bypass it.
  if (/자동입력방지|자동입력 방지|로봇이 아닙니다|본인인증을 진행|보안 확인을 완료/.test(body)) return fail('보안 확인을 직접 완료해 주세요 — 끝나면 이어서 누릅니다.');
  if ([...document.querySelectorAll('iframe,[id*="captcha"],[class*="aptcha"]')].filter(visible).some(e => /captcha|sec\.naver/i.test([e.src, e.id, e.className].join(' ')))) return fail('보안 확인을 직접 완료해 주세요 — 끝나면 이어서 누릅니다.');
  const buttons = [...new Set(document.querySelectorAll('[data-click-code="submitbutton.submit"],[data-tst_submit_click],button.btn_request,button[class*="__btn_request__"]'))].filter(visible);
  if (buttons.length !== 1) return fail(buttons.length ? '최종 버튼이 여러 개입니다. 직접 확인해 주세요.' : '최종 버튼이 표시되기를 기다립니다.', buttons.length > 1);
  const button = buttons[0], caption = button.textContent.replace(/\s+/g, ' ').trim();
  if (!CAPTIONS.includes(caption)) return fail(`지원하는 최종 버튼이 아닙니다('${caption}'). 직접 진행해 주세요.`, true);
  if (button.disabled || button.getAttribute('aria-disabled') === 'true' || hasClass(button, 'disabled')) return fail('필수 입력·약관 동의를 기다립니다 — 최종 버튼이 아직 비활성화되어 있습니다.');
  const pay = /결제/.test(caption);
  // Amount to be paid now: ChargeList `price_total` > `price` > `num` (the struck-through original price is a <del>,
  // the on-site remainder sits in `price_on_site`). Anything else ambiguous stops the click.
  const totals = [...document.querySelectorAll('[class*="__price_total__"],.price_total,.booking_price_total')].filter(visible);
  if (totals.length > 1) return fail('결제 금액 영역이 여러 개입니다. 직접 확인해 주세요.', true);
  let amount = 0;
  if (totals.length === 1) {
    const nums = [...totals[0].querySelectorAll('[class*="__num__"],.num')].filter(e => !e.closest('[class*="price_on_site"],.price_on_site,del'));
    const texts = nums.length ? nums.map(e => e.textContent) : [...(totals[0].innerText || '').matchAll(/[0-9][0-9,]*\s*원/g)].map(m => m[0]);
    const prices = texts.map(t => String(t).replace(/[^0-9]/g, '')).filter(Boolean).map(Number);
    if (prices.length !== 1 || !Number.isSafeInteger(prices[0])) return fail('결제 금액이 여러 개이거나 불명확합니다. 직접 확인해 주세요.', true);
    amount = prices[0];
  } else if (pay) return fail('결제 금액이 표시되기를 기다립니다.');
  if (!Number.isSafeInteger(maxAmount) || maxAmount <= 0) return fail('결제 금액 상한이 없습니다.', true);
  if (amount > maxAmount) return fail(`결제 금액 ${amount.toLocaleString('ko-KR')}원이 설정한 상한 ${maxAmount.toLocaleString('ko-KR')}원을 넘습니다. 누르지 않습니다.`, true);
  const key = 'kkul.naver.final:' + product.business + ':' + product.theme + ':' + date + ':' + time;
  try { if (sessionStorage.getItem(key)) return fail('이미 최종 버튼을 눌렀습니다. 중복 클릭하지 않습니다.', true); }
  catch { return fail('중복 방지 기록을 사용할 수 없습니다.', true); }
  const info = { caption, amount, pay };
  if (action !== 'confirm') return { ok: true, ready: true, ...info, msg: '최종 버튼 조건 확인됨' };
  // Record BEFORE the click. A navigation/timeout must never cause resubmission.
  sessionStorage.setItem(key, 'requested');
  button.click();
  return { ok: true, clicked: true, ...info, msg: `'${caption}' 1회 클릭` };
}

/**
 * 네이버페이 주문서(orders.pay.naver.com/order/checkout/…) 의 'N원 결제하기' 게이트. 2026-12-08 실화면 구조:
 * 상품명 `ProductSummary_name`, 업체 `Merchant_highlight`, 총 주문금액 `ProductPrice_desc-total`,
 * 버튼 `button[data-nlog-area="order_pay_button"]`(숫자 롤링 애니메이션은 aria-hidden, 실제 금액은 .blind).
 * 결제수단·포인트·후불결제는 건드리지 않는다 — 이미 선택된 결제수단 그대로. 비밀번호·인증은 사람.
 */
export function naverPayPage({ product, maxAmount, action = 'read' }) {
  const fail = (msg, blocked = false) => ({ ok: false, msg, blocked });
  const visible = e => !!e?.getClientRects().length;
  // CSS modules here are `Module_local__hash` (booking.naver.com uses `Module__local__hash`).
  const local = c => c.replace(/__[^_]+$/, '').replace(/^[^_]+_/, '');
  const disabledLook = e => String(e?.className ?? '').split(/\s+/).some(c => /(^|-)disabled$/.test(local(c)));
  const squash = s => String(s ?? '').replace(/\s+/g, '');
  const won = s => { const d = String(s ?? '').replace(/[^0-9]/g, ''); return d ? Number(d) : NaN; };
  const one = sel => { const all = [...document.querySelectorAll(sel)].filter(visible); return all.length === 1 ? all[0] : all.length ? 'many' : null; };
  const url = new URL(location.href);
  const order = url.pathname.match(/^\/order\/checkout\/[A-Za-z0-9_-]+\/([A-Za-z0-9_-]+)\/?$/);
  if (url.hostname !== 'orders.pay.naver.com' || !order) return fail('네이버페이 주문서가 아닙니다. 브라우저에서 결제 상태를 확인하세요.', true);
  const body = document.body?.innerText || '';
  if (/접속이 지연|요청이 너무 많|비정상적인 접근/.test(body)) return fail('네이버 접근 제한 화면입니다. 직접 확인해 주세요.', true);
  // The product summary must name the target item (single item order) — names are the Naver item names in naver-products.json.
  const name = one('[class*="ProductSummary_name__"]');
  if (!name) return fail('주문 상품이 표시되기를 기다립니다.');
  if (name === 'many' || squash(name.textContent) !== squash(product.name)) return fail(`주문 상품이 목표('${product.name}')와 다릅니다. 직접 확인해 주세요.`, true);
  const count = one('[class*="ProductSummary_text-count__"]');
  if (count && count !== 'many' && !/^총1건$/.test(squash(count.textContent))) return fail('주문 상품이 1건이 아닙니다. 직접 확인해 주세요.', true);
  const merchant = one('[class*="Merchant_highlight__"]');
  if (merchant === 'many') return fail('판매자 정보가 여러 개입니다. 직접 확인해 주세요.', true);
  if (merchant) {
    const m = squash(merchant.textContent), b = squash(product.branch);
    if (!m || !b || !(m.includes(b) || b.includes(m))) return fail(`판매자('${merchant.textContent.trim()}')가 목표 지점과 다릅니다. 직접 확인해 주세요.`, true);
  }
  const totalEl = one('[class*="ProductPrice_desc-total__"]');
  if (!totalEl) return fail('총 주문금액이 표시되기를 기다립니다.');
  if (totalEl === 'many') return fail('총 주문금액이 여러 개입니다. 직접 확인해 주세요.', true);
  const total = won(totalEl.textContent);
  if (!Number.isSafeInteger(total) || total <= 0) return fail('총 주문금액이 불명확합니다. 직접 확인해 주세요.', true);
  if (!Number.isSafeInteger(maxAmount) || maxAmount <= 0) return fail('결제 금액 상한이 없습니다.', true);
  if (total > maxAmount) return fail(`총 주문금액 ${total.toLocaleString('ko-KR')}원이 설정한 상한 ${maxAmount.toLocaleString('ko-KR')}원을 넘습니다. 누르지 않습니다.`, true);
  const buttons = [...new Set(document.querySelectorAll('button[data-nlog-area="order_pay_button"],button[class*="SubmitButton_button-pay__"]'))].filter(visible);
  if (buttons.length !== 1) return fail(buttons.length ? '결제 버튼이 여러 개입니다. 직접 확인해 주세요.' : '결제 버튼이 표시되기를 기다립니다.', buttons.length > 1);
  const button = buttons[0];
  const copy = button.cloneNode(true);
  copy.querySelectorAll('[aria-hidden="true"]').forEach(e => e.remove());
  const caption = copy.textContent.replace(/\s+/g, ' ').trim();
  const shown = caption.match(/^([0-9][0-9,]*)\s*원\s*결제하기$/);
  if (!shown) return fail(`지원하는 결제 버튼이 아닙니다('${caption}'). 직접 결제해 주세요.`, true);
  const amount = won(shown[1]);
  // Points may lower what the button charges; it may never exceed the order total.
  if (!Number.isSafeInteger(amount) || amount > total) return fail('결제 버튼 금액이 총 주문금액과 맞지 않습니다. 직접 확인해 주세요.', true);
  if (button.disabled || button.getAttribute('aria-disabled') === 'true' || disabledLook(button)) return fail('결제 버튼이 아직 비활성화되어 있습니다.');
  if (![...document.querySelectorAll('input[name="payment"]')].some(e => e.checked)) return fail('결제수단 선택을 기다립니다 — 직접 선택해 주세요.');
  const key = 'kkul.naver.pay:' + order[1];
  try { if (sessionStorage.getItem(key)) return fail('이미 결제하기를 눌렀습니다. 중복 클릭하지 않습니다.', true); }
  catch { return fail('중복 방지 기록을 사용할 수 없습니다.', true); }
  const info = { caption, amount, total, pay: true };
  if (action !== 'confirm') return { ok: true, ready: true, ...info, msg: '결제하기 조건 확인됨' };
  sessionStorage.setItem(key, 'requested');
  button.click();
  return { ok: true, clicked: true, ...info, msg: `'${caption}' 1회 클릭` };
}
