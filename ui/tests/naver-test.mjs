import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { naverProduct, parseNaverProduct, naverPreview, naverOpenInfo, validateNaverRun, driveNaver, validNaverDate, naverTimes as naverTimesOf } from '../naver.mjs';
import { naverPage } from '../naver-browser.mjs';

const product = naverProduct('843881', '6627331');
test('registry selects the exact Naver business and theme; rejects arbitrary hosts and duplicate coordinates', () => {
  assert.equal(product.name, '바야흐로,여름이었다.');
  assert.throws(() => naverProduct('843881', '1'));
  assert.throws(() => parseNaverProduct({ ...product, url: 'https://example.com/booking/12/bizes/843881/items/6627331' }));
});
test('weekday schedules distinguish Wednesday 19:20 from Friday 19:10, without claiming availability', () => {
  const wed = naverPreview('843881', '6627331', '2026-09-16');
  const fri = naverPreview('843881', '6627331', '2026-09-18');
  assert.ok(wed.slots.some(s => s.time === '19:20'));
  assert.ok(!wed.slots.some(s => s.time === '19:10'));
  assert.ok(fri.slots.some(s => s.time === '19:10'));
  assert.ok(wed.preview && wed.slots.every(s => !s.open));
});
test('calendar window opens September 16 at September 10 midnight KST', () => {
  assert.equal(naverOpenInfo('843881', '6627331', '2026-09-16').openAt, '2026-09-10T00:00:00+09:00');
  assert.equal(validNaverDate('2026-02-30'), false);
  assert.throws(() => naverPreview('843881', '6627331', 'not-a-date'));
});
test('dry run needs no selected time; wrong time and malformed dates are rejected', () => {
  assert.equal(validateNaverRun({ zizum: '843881', theme: '6627331', date: '2030-09-16', dry: true }).time, '');
  assert.throws(() => validateNaverRun({ zizum: '843881', theme: '6627331', date: '2030-09-16', times: '25:00' }));
});
// dom 'legacy' = 2026-09 plain classes; 'modules' = 2026-12 live page (CSS modules, aria-pressed, data-click-code).
function browser({ dom = 'legacy', locked = false, soldOut = false, selected = true, stale = false, login = true, rateLimit = false, shiftDays = 0 } = {}) {
  const modern = dom === 'modules';
  const C = modern
    ? { date: 'MonthCalendar__calendar_date__MJkJC', unsel: 'MonthCalendar__unselectable__yGwZ+', sel: 'MonthCalendar__selected__2EMre', time: 'GridSlotPicker__btn_time__lMKk+', tunsel: 'GridSlotPicker__unselectable__B8Yxk', next: 'NextButton__btn_next__4hAoO' }
    : { date: 'calendar_date', unsel: 'unselectable', sel: 'selected', time: 'btn_time', tunsel: 'unselectable', next: 'btn_next' };
  const pressedAttr = modern ? 'aria-pressed' : 'aria-selected';
  const date = '2026-09-16', time = '19:20', clicks = { date: 0, time: 0, next: 0 };
  const button = (text, cls, attrs, click, num) => ({ textContent: text, className: cls, disabled: false,
    getClientRects: () => [1], getAttribute: n => attrs[n] ?? null,
    classList: { contains: c => cls.split(' ').includes(c) }, click,
    ...(num !== undefined && { querySelector: q => q === '[class*="num"]' ? { textContent: String(num) } : null }) });
  // September 2026 grid starts on Sunday August 30; cell 17 is the 16th.
  const dayNum = i => new Date(Date.UTC(2026, 7, 30 + i + shiftDays)).getUTCDate();
  const days = Array.from({ length: 35 }, (_, i) => {
    const target = i === 17, closed = target && (locked || soldOut);
    const cls = [C.date, (!target || closed) && C.unsel, target && C.sel].filter(Boolean).join(' ');
    return button(target && soldOut ? dayNum(i) + '매진' : String(dayNum(i)), cls,
      { [pressedAttr]: target ? 'true' : 'false', 'aria-disabled': target && !locked ? 'false' : 'true' }, () => { clicks.date++; }, modern ? dayNum(i) : undefined);
  });
  const slot = button('오후 7:20', C.time, { [pressedAttr]: selected ? 'true' : 'false' }, () => { clicks.time++; });
  const next = button('다음', C.next, {}, () => { clicks.next++; });
  const cal = { getClientRects: () => [1], querySelector: q => q.includes('calendar_title') ? { textContent: '2026.9' } : null, querySelectorAll: () => days };
  const key = 'schedule(' + JSON.stringify({ input: { bizItemId: product.theme, businessId: product.business, startDateTime: date + 'T00:00:00+09:00', endDateTime: date + 'T00:00:00+09:00' } }) + ')';
  const has = (q, ...names) => q.split(',').some(part => names.includes(part.trim()));
  const context = vm.createContext({ URL, location: { href: product.url }, window: { __APOLLO_STATE__: { ROOT_QUERY: { [key]: { bizItemSchedule: { hourly: [] } } } } }, document: {
    title: product.name, body: { innerText: rateLimit ? '요청이 너무 많습니다' : stale ? '9. 15(화)' : '9. 16(수)' },
    querySelectorAll: q => has(q, '.calendar_month', '[class*="MonthCalendar__root"]') ? [cal]
      : has(q, '.time_list .btn_time', '[data-click-code="calendar.time"] button') ? [slot]
      : q === 'a,button' ? (login ? [button('로그아웃', '', {}, () => {})] : [])
      : q === '[data-click-code="nextbuttonview.request"]' ? [next] : (() => { throw new Error('Unexpected selector ' + q); })(),
  } });
  return { clicks, read: action => vm.runInContext(`(${naverPage.toString()})(${JSON.stringify({ product, date, time, action })})`, context) };
}
for (const dom of ['legacy', 'modules']) {
  test(`[${dom}] locked + selected date never exposes slots or clicks a next button`, () => {
    const b = browser({ dom, locked: true });
    const state = b.read('read');
    assert.equal(state.loaded, false); assert.equal(state.msg, '선택한 날짜가 아직 열리지 않았습니다');
    assert.equal(b.read('next').ok, false);
    b.read('date'); assert.deepEqual(b.clicks, { date: 0, time: 0, next: 0 });
  });
  test(`[${dom}] sold-out date is reported as sold out, not as unopened, and is never clicked`, () => {
    const b = browser({ dom, soldOut: true });
    const state = b.read('read');
    assert.equal(state.soldOut, true); assert.equal(state.loaded, false); assert.match(state.msg, /매진/);
    b.read('date'); assert.equal(b.read('next').ok, false); assert.deepEqual(b.clicks, { date: 0, time: 0, next: 0 });
  });
  test(`[${dom}] stale date header and logged-out state prevent proceeding`, () => {
    const stale = browser({ dom, stale: true }); assert.equal(stale.read('next').ok, false);
    const out = browser({ dom, login: false }); assert.equal(out.read('next').ok, false);
  });
  test(`[${dom}] time selection must be reflected before next; next clicks at most once`, () => {
    const pending = browser({ dom, selected: false }); assert.equal(pending.read('next').ok, false);
    const b = browser({ dom });
    const state = b.read('read');
    assert.equal(state.loaded, true); assert.equal(JSON.stringify(state.slots), JSON.stringify([{ num: '19:20', time: '19:20', open: true, selected: true }]));
    assert.equal(b.read('next').clicked, true); assert.equal(b.read('next').ok, false);
    assert.equal(b.clicks.next, 1);
  });
  test(`[${dom}] rate-limit screen blocks normal retry flow`, () => { assert.equal(browser({ dom, rateLimit: true }).read('read').blocked, true); });
}
test('[modules] a calendar whose day numbers disagree with the computed dates stops before any click', () => {
  const b = browser({ dom: 'modules', shiftDays: 1 });
  const state = b.read('read');
  assert.equal(state.blocked, true); assert.match(state.msg, /배치/);
  assert.equal(b.read('next').ok, false); assert.deepEqual(b.clicks, { date: 0, time: 0, next: 0 });
});
test('every weekday has its own timetable (Sunday = weekend, Monday = weekday, 2026-12-04 live)', () => {
  assert.deepEqual(Object.keys(product.timesByWeekday).sort(), ['0', '1', '2', '3', '4', '5', '6']);
  assert.ok(naverPreview('843881', '6627331', '2026-12-06').slots.some(s => s.time === '19:10'));
  assert.ok(!naverPreview('843881', '6627331', '2026-12-06').slots.some(s => s.time === '19:20'));
  assert.ok(naverPreview('843881', '6627331', '2026-12-07').slots.some(s => s.time === '19:20'));
  assert.equal(naverPreview('843881', '6627331', '2026-12-07').slots.length, 9);
});
function driver(read, options = {}) {
  let clock = 0, refreshes = 0;
  return { run: () => driveNaver({ read, refresh: async () => { refreshes++; }, focus: async () => {}, deadline: 2000,
    now: () => clock, nap: async ms => { clock += ms; }, log: () => {}, ...options }), refreshes: () => refreshes };
}
test('scheduler retries reversible selections until hydration reflects them, then confirms arrival', async () => {
  let dates = 0, times = 0, next = 0;
  const d = driver(async action => {
    if (action === 'date') { dates++; return {}; }
    if (action === 'time') { times++; return {}; }
    if (action === 'next') { next++; return { clicked: true }; }
    return next ? { request: true } : { loaded: dates >= 2, loggedIn: true, wantTime: '19:20', slots: [{ time: '19:20', open: true, selected: times >= 2 }] };
  });
  assert.equal(await d.run(), 'request'); assert.equal(dates, 2); assert.equal(times, 2); assert.equal(next, 1);
});
test('scheduler never repeats next or refreshes while arrival is uncertain', async () => {
  let next = 0;
  const d = driver(async a => a === 'next' ? (next++, { clicked: true }) : { loaded: true, loggedIn: true, wantTime: '19:20', slots: [{ time: '19:20', open: true, selected: true }] });
  await assert.rejects(d.run(), /중복 클릭하지 않고/); assert.equal(next, 1); assert.equal(d.refreshes(), 0);
});
test('manual mode hands off without selecting a time or proceeding', async () => {
  const actions = [];
  const d = driver(async a => { actions.push(a); return { loaded: true, wantTime: '19:20', slots: [{ time: '19:20', open: true }] }; }, { auto: false });
  assert.equal(await d.run(), 'manual'); assert.deepEqual(actions, ['read']);
});
test('scheduler immediately stops on access restriction', async () => {
  const d = driver(async () => ({ blocked: true, msg: '요청 제한' }));
  await assert.rejects(d.run(), /요청 제한/); assert.equal(d.refreshes(), 0);
});
test('찰리이스케이프 1·2호점: 상품 좌표, 평일/주말 시간표, 7일 전 22:00 오픈 (2026-12-08 공지·달력 실측)', () => {
  const one = naverProduct('1105850', '5739089'), two = naverProduct('1585385', '7411891');
  assert.equal(one.name, '퀴즈카페'); assert.equal(two.name, '퀴즈카페2');
  assert.equal(one.branch, '찰리이스케이프 1호점'); assert.equal(two.branch, '찰리이스케이프 2호점');
  for (const p of [one, two]) {
    assert.deepEqual(naverTimesOf(p, '2026-12-15'), ['15:00', '19:20']);          // 화요일
    assert.deepEqual(naverTimesOf(p, '2026-12-19'), ['10:10', '14:30', '18:50']); // 토요일
  }
  // 12/8 14시에 12/14 까지 열려 있고 12/15 는 닫혀 있었다 → 12/15 는 12/8 22:00 오픈
  assert.equal(naverOpenInfo('1585385', '7411891', '2026-12-15').openAt, '2026-12-08T22:00:00+09:00');
  assert.equal(naverOpenInfo('1105850', '5739089', '2026-12-14').openAt, '2026-12-07T22:00:00+09:00');
});
