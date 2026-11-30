'use strict';
// 실행: node --test test/
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 4300 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const ADMIN_CODE = 'test-admin-code';
let proc, dir;

class Client {
  constructor() { this.cookie = ''; }
  async req(method, url, body, opts = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (!opts.noCsrf) headers['X-Requested-With'] = 'pt';
    if (this.cookie) headers.Cookie = this.cookie;
    const r = await fetch(BASE + '/api' + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    let j = {}; try { j = await r.json(); } catch (_) {}
    return { status: r.status, body: j };
  }
  get(u) { return this.req('GET', u); }
  post(u, b, o) { return this.req('POST', u, b || {}, o); }
  put(u, b) { return this.req('PUT', u, b || {}); }
  del(u) { return this.req('DELETE', u); }
}

const dateOf = (offset) => {
  const d = new Date(Date.now() + 9 * 3600e3 + offset * 86400e3);
  return d.toISOString().slice(0, 10);
};

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-'));
  proc = spawn('node', [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT, DATA_DIR: dir, ADMIN_CODE, SIGNUP_PER_HOUR: '500' }, stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/healthz'); if (r.ok) return; } catch (_) {}
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error('서버가 시작되지 않았습니다');
});
after(() => { proc && proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); });

const S = {}; // 공유 상태

test('관리자 로그인: 틀린 코드 거부, 맞는 코드 허용', async () => {
  const a = new Client();
  assert.equal((await a.post('/login', { role: 'admin', secret: 'nope' })).status, 401);
  assert.equal((await a.post('/login', { role: 'admin', secret: ADMIN_CODE })).status, 200);
  S.admin = a;
  assert.equal((await a.get('/me')).body.role, 'admin');
});

test('로그인 없이 접근 / CSRF 헤더 없이 쓰기 거부', async () => {
  const anon = new Client();
  assert.equal((await anon.get('/me')).status, 401);
  assert.equal((await anon.get('/admin/members')).status, 401);
  assert.equal((await S.admin.post('/admin/trainers', { name: 'x', pw: '1234' }, { noCsrf: true })).status, 403);
});

test('관리자: 트레이너 등록 (비밀번호는 응답에 노출되지 않음)', async () => {
  const r1 = await S.admin.post('/admin/trainers', { name: '김트레', pw: 'trainer1', bio: '재활 전문', career: '2015~ 필라테스\n2019~ 재활' });
  assert.equal(r1.status, 200);
  S.t1 = r1.body.id;
  const r2 = await S.admin.post('/admin/trainers', { name: '박코치', pw: 'trainer2' });
  S.t2 = r2.body.id;
  const list = await S.admin.get('/admin/trainers');
  assert.equal(list.body.length, 2);
  assert.ok(!JSON.stringify(list.body).includes('pw_hash'));
  assert.equal((await S.admin.post('/admin/trainers', { name: '', pw: '1234' })).status, 400);
  assert.equal((await S.admin.post('/admin/trainers', { name: '짧은비번', pw: '12' })).status, 400);
});

test('회원 가입 / 로그인 / 중복 연락처', async () => {
  const mk = async (name, phone) => {
    const c = new Client();
    const r = await c.post('/signup', { agree: true, name, phone, pw: 'member1234', age: '34', gender: '여', pain: '어깨 통증', goal: '자세 교정' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return c;
  };
  S.m1 = await mk('회원A', '010-1111-2222');
  S.m2 = await mk('회원B', '01033334444');
  S.m3 = await mk('회원C', '01055556666');
  assert.equal((await new Client().post('/signup', { name: '동의없음', phone: '01077770000', pw: 'abcd1234' })).status, 400);
  assert.equal((await new Client().post('/signup', { agree: true, name: '중복', phone: '01011112222', pw: 'abcd1234' })).status, 409);
  const me = await S.m1.get('/me');
  assert.equal(me.body.user.phone, '01011112222');
  assert.equal(me.body.user.remaining, 0);
  const re = new Client();
  assert.equal((await re.post('/login', { role: 'member', phone: '010-1111-2222', pw: 'member1234' })).status, 200);
  S.m1id = me.body.user.id;
  S.m2id = (await S.m2.get('/me')).body.user.id;
  S.m3id = (await S.m3.get('/me')).body.user.id;
});

test('권한 분리: 회원은 관리자/트레이너 기능을 쓸 수 없다', async () => {
  for (const url of ['/admin/members', '/admin/trainers', '/admin/bookings', `/staff/day?date=${dateOf(1)}`, '/staff/bookings', '/members/search?q=a']) {
    assert.equal((await S.m1.get(url)).status, 403, url);
  }
  assert.equal((await S.m1.post(`/admin/members/${S.m1id}/credits`, { delta: 100 })).status, 403);
  assert.equal((await S.m1.post('/blocks', { date: dateOf(1), from: '06:00', to: '23:00', closed: true })).status, 403);
  assert.equal((await S.m1.put('/admin/code', { current: ADMIN_CODE, next: 'hacked123' })).status, 403);
});

test('횟수가 0이면 예약 불가 (인포데스크 안내 문구)', async () => {
  const r = await S.m1.post('/bookings', { trainer_id: S.t1, date: dateOf(1), time: '10:00' });
  assert.equal(r.status, 402);
  assert.match(r.body.error, /인포데스크/);
});

test('관리자가 횟수 충전 → 예약 → 횟수 차감', async () => {
  assert.equal((await S.admin.post(`/admin/members/${S.m1id}/credits`, { delta: 2 })).body.remaining, 2);
  await S.admin.post(`/admin/members/${S.m2id}/credits`, { delta: 5 });
  await S.admin.post(`/admin/members/${S.m3id}/credits`, { delta: 5 });
  const r = await S.m1.post('/bookings', { trainer_id: S.t1, date: dateOf(1), time: '10:00', note: '어깨 위주' });
  assert.equal(r.status, 200);
  assert.equal(r.body.remaining, 1);
  S.b1 = r.body.id;
  assert.equal((await S.m1.get('/me')).body.user.remaining, 1);
});

test('중복 예약 차단: 같은 트레이너·시간 / 같은 회원·시간', async () => {
  const same = await S.m2.post('/bookings', { trainer_id: S.t1, date: dateOf(1), time: '10:00' });
  assert.equal(same.status, 409);
  const clash = await S.m1.post('/bookings', { trainer_id: S.t2, date: dateOf(1), time: '10:00' });
  assert.equal(clash.status, 409);
  assert.match(clash.body.error, /같은 시간/);
});

test('동시에 20명이 같은 시간을 눌러도 정확히 1건만 성공', async () => {
  const names = [];
  const clients = [];
  for (let i = 0; i < 20; i++) {
    const c = new Client();
    const phone = '0107000' + String(1000 + i);
    await c.post('/signup', { agree: true, name: '동시' + i, phone, pw: 'pw123456' });
    const id = (await c.get('/me')).body.user.id;
    await S.admin.post(`/admin/members/${id}/credits`, { delta: 1 });
    clients.push(c); names.push(id);
  }
  const results = await Promise.all(clients.map(c => c.post('/bookings', { trainer_id: S.t2, date: dateOf(2), time: '07:15' })));
  const ok = results.filter(r => r.status === 200).length;
  const conflict = results.filter(r => r.status === 409).length;
  assert.equal(ok, 1);
  assert.equal(conflict, 19);
  // 실패한 회원은 횟수가 차감되지 않아야 함
  const rem = await Promise.all(clients.map(c => c.get('/me')));
  const total = rem.reduce((a, r) => a + r.body.user.remaining, 0);
  assert.equal(total, 19);
});

test('지난 시간 / 잘못된 입력 / 운영시간 밖 예약 거부', async () => {
  assert.equal((await S.m2.post('/bookings', { trainer_id: S.t1, date: dateOf(-1), time: '10:00' })).status, 400);
  assert.equal((await S.m2.post('/bookings', { trainer_id: S.t1, date: dateOf(1), time: '05:45' })).status, 400);
  assert.equal((await S.m2.post('/bookings', { trainer_id: S.t1, date: dateOf(1), time: '23:00' })).status, 400);
  assert.equal((await S.m2.post('/bookings', { trainer_id: S.t1, date: dateOf(1), time: '10:07' })).status, 400);
  assert.equal((await S.m2.post('/bookings', { trainer_id: S.t1, date: '2026-13-40', time: '10:00' })).status, 400);
  assert.equal((await S.m2.post('/bookings', { trainer_id: S.t1, date: dateOf(200), time: '10:00' })).status, 400);
  assert.equal((await S.m2.post('/bookings', { trainer_id: 9999, date: dateOf(1), time: '10:00' })).status, 404);
});

test('시간표(slots)는 예약된 시간만 알려주고 누가 예약했는지는 숨긴다', async () => {
  const r = await S.m2.get(`/slots?trainer_id=${S.t1}&date=${dateOf(1)}`);
  assert.deepEqual(r.body.taken, ['10:00']);
  assert.ok(!JSON.stringify(r.body).includes('회원A'));
  assert.deepEqual(r.body.busy, []); // 회원B 본인 예약은 없음
  assert.deepEqual((await S.m1.get(`/slots?trainer_id=${S.t2}&date=${dateOf(1)}`)).body.busy, ['10:00']);
});

test('트레이너: 로그인, 자기 예약의 회원 정보만 볼 수 있다', async () => {
  const t1 = new Client(), t2 = new Client();
  assert.equal((await t1.post('/login', { role: 'trainer', id: S.t1, pw: 'wrong' })).status, 401);
  assert.equal((await t1.post('/login', { role: 'trainer', id: S.t1, pw: 'trainer1' })).status, 200);
  assert.equal((await t2.post('/login', { role: 'trainer', id: S.t2, pw: 'trainer2' })).status, 200);
  S.tc1 = t1; S.tc2 = t2;
  const day1 = await t1.get(`/staff/day?date=${dateOf(1)}`);
  assert.equal(day1.body.bookings.length, 1);
  assert.equal(day1.body.bookings[0].member_name, '회원A');
  assert.equal(day1.body.bookings[0].pain, '어깨 통증');
  assert.equal(day1.body.bookings[0].remaining, 1);
  // 다른 트레이너의 일정에는 보이지 않는다
  const day2 = await t2.get(`/staff/day?date=${dateOf(1)}`);
  assert.equal(day2.body.bookings.length, 0);
  // 트레이너는 다른 트레이너 id를 지정해도 자기 일정만 본다
  const sneaky = await t2.get(`/staff/day?date=${dateOf(1)}&trainer_id=${S.t1}`);
  assert.equal(sneaky.body.bookings.length, 0);
  // 트레이너는 관리자 기능 불가
  assert.equal((await t1.get('/admin/members')).status, 403);
  assert.equal((await t1.post('/admin/trainers', { name: 'x', pw: '1234' })).status, 403);
});

test('회원은 남의 예약을 취소할 수 없다 / 본인은 취소하면 횟수 복구', async () => {
  assert.equal((await S.m2.del(`/bookings/${S.b1}`)).status, 403);
  assert.equal((await S.tc2.del(`/bookings/${S.b1}`)).status, 403);
  const r = await S.m1.del(`/bookings/${S.b1}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.remaining, 2);
  assert.equal((await S.m1.del(`/bookings/${S.b1}`)).status, 404);
});

test('알림: 회원·트레이너·관리자에게 각각 정확히 1번씩 (중복 없음)', async () => {
  const m = (await S.m1.get('/notifs')).body.items.filter(n => n.msg.includes('예약'));
  assert.equal(m.length, 2); // 예약 완료 + 예약 취소
  const t = (await S.tc1.get('/notifs')).body.items;
  assert.equal(t.length, 2);
  const a = (await S.admin.get('/notifs')).body.items.filter(n => n.msg.includes('회원A'));
  assert.equal(a.length, 2);
  // 다른 회원에게는 가지 않는다
  assert.equal((await S.m3.get('/notifs')).body.items.filter(n => n.msg.includes('회원A')).length, 0);
  await S.m1.post('/notifs/read');
  assert.equal((await S.m1.get('/notifs')).body.unread, 0);
});

test('트레이너 시간 닫기/열기: 닫힌 시간은 예약 불가, 예약된 칸은 닫히지 않음', async () => {
  const d = dateOf(3);
  const c = await S.tc1.post('/blocks', { date: d, from: '12:00', to: '13:00', closed: true });
  assert.equal(c.body.changed, 4);
  const slots = await S.m2.get(`/slots?trainer_id=${S.t1}&date=${d}`);
  assert.deepEqual(slots.body.closed, ['12:00', '12:15', '12:30', '12:45']);
  const r = await S.m2.post('/bookings', { trainer_id: S.t1, date: d, time: '12:15' });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /닫아 둔/);
  // 예약 잡고 그 칸 포함해서 닫기 → 예약 칸은 건너뜀
  await S.m2.post('/bookings', { trainer_id: S.t1, date: d, time: '14:00' });
  const c2 = await S.tc1.post('/blocks', { date: d, from: '13:45', to: '14:30', closed: true });
  assert.equal(c2.body.changed, 2); // 13:45, 14:15 (예약된 14:00 은 건너뜀)
  const day = await S.tc1.get(`/staff/day?date=${d}`);
  assert.ok(!day.body.closed.includes('14:00'));
  const o = await S.tc1.post('/blocks', { date: d, from: '12:00', to: '13:00', closed: false });
  assert.equal(o.body.changed, 4);
  assert.equal((await S.m3.post('/bookings', { trainer_id: S.t1, date: d, time: '12:15' })).status, 200);
  // 다른 트레이너 시간을 트레이너가 닫을 수 없다 (trainer_id를 줘도 무시)
  await S.tc2.post('/blocks', { date: d, from: '09:00', to: '10:00', closed: true, trainer_id: S.t1 });
  assert.ok(!(await S.tc1.get(`/staff/day?date=${d}`)).body.closed.includes('09:00'));
  assert.ok((await S.tc2.get(`/staff/day?date=${d}`)).body.closed.includes('09:00'));
});

test('트레이너/관리자가 회원 대신 예약', async () => {
  const find = await S.tc1.get('/members/search?q=' + encodeURIComponent('회원C'));
  assert.equal(find.body.length, 1);
  assert.equal(find.body[0].tail, '6666');
  assert.equal(find.body[0].phone, undefined); // 트레이너에겐 전체 번호 숨김
  const r = await S.tc1.post('/bookings', { member_id: find.body[0].id, date: dateOf(4), time: '09:00' });
  assert.equal(r.status, 200);
  const r2 = await S.admin.post('/bookings', { trainer_id: S.t2, member_id: S.m2id, date: dateOf(4), time: '09:00' });
  assert.equal(r2.status, 200);
  const adminFind = await S.admin.get('/members/search?q=' + encodeURIComponent('회원C'));
  assert.equal(adminFind.body[0].phone, '01055556666');
});

test('횟수 조정: 차감, 0 아래로 내려가지 않음, 잘못된 값 거부', async () => {
  const id = S.m3id;
  const before = (await S.admin.get('/admin/members')).body.find(m => m.id === id);
  const r = await S.admin.post(`/admin/members/${id}/credits`, { delta: -1000 });
  assert.equal(r.body.credits, 0);
  assert.equal(r.body.remaining, 0);
  assert.equal((await S.admin.post(`/admin/members/${id}/credits`, { delta: 0 })).status, 400);
  assert.equal((await S.admin.post(`/admin/members/${id}/credits`, { delta: 5000 })).status, 400);
  assert.ok(before.credits >= 0);
});

test('로그인 시도 제한: 5번 틀리면 잠금', async () => {
  const c = new Client();
  let last;
  for (let i = 0; i < 6; i++) last = await c.post('/login', { role: 'member', phone: '01099990000', pw: 'bad' + i });
  assert.equal(last.status, 429);
});

test('회원 정보 수정 / 비밀번호 변경', async () => {
  const r = await S.m1.put('/profile', { name: '회원A2', age: '35', gender: '여', pain: '무릎', goal: '계단 오르기' });
  assert.equal(r.body.pain, '무릎');
  assert.equal((await S.m1.put('/password', { old: 'wrong', pw: 'newpass1' })).status, 401);
  assert.equal((await S.m1.put('/password', { old: 'member1234', pw: 'newpass1' })).status, 200);
  const re = new Client();
  assert.equal((await re.post('/login', { role: 'member', phone: '01011112222', pw: 'member1234' })).status, 401);
  assert.equal((await re.post('/login', { role: 'member', phone: '01011112222', pw: 'newpass1' })).status, 200);
});

test('관리자: 트레이너 삭제는 예정 예약이 없을 때만, 인증번호 변경', async () => {
  assert.equal((await S.admin.del(`/admin/trainers/${S.t1}`)).status, 409);
  const t3 = (await S.admin.post('/admin/trainers', { name: '임시', pw: 'temp1234' })).body.id;
  assert.equal((await S.admin.del(`/admin/trainers/${t3}`)).status, 200);
  assert.equal((await new Client().post('/login', { role: 'trainer', id: t3, pw: 'temp1234' })).status, 401);
  assert.equal((await S.admin.put('/admin/code', { current: 'wrong', next: 'newadmincode' })).status, 401);
  assert.equal((await S.admin.put('/admin/code', { current: ADMIN_CODE, next: '12' })).status, 400);
  assert.equal((await S.admin.put('/admin/code', { current: ADMIN_CODE, next: 'newadmincode' })).status, 200);
  assert.equal((await new Client().post('/login', { role: 'admin', secret: ADMIN_CODE })).status, 401);
  assert.equal((await new Client().post('/login', { role: 'admin', secret: 'newadmincode' })).status, 200);
});

test('로그아웃하면 세션이 무효화된다', async () => {
  const c = new Client();
  await c.post('/login', { role: 'member', phone: '01011112222', pw: 'newpass1' });
  const cookie = c.cookie;
  assert.equal((await c.post('/logout')).status, 200);
  const stale = new Client(); stale.cookie = cookie;
  assert.equal((await stale.get('/me')).status, 401);
});

test('접속 주소 안내는 관리자만 볼 수 있다', async () => {
  const a = await S.admin.get('/admin/addresses');
  assert.equal(a.status, 200);
  assert.ok(Array.isArray(a.body.urls));
  for (const u of a.body.urls) assert.match(u, /^http:\/\/\d+\.\d+\.\d+\.\d+:\d+$/);
  assert.equal((await S.m2.get('/admin/addresses')).status, 403);
  assert.equal((await new Client().get('/admin/addresses')).status, 401);
});

test('정적 파일 · 보안 헤더', async () => {
  const r = await fetch(BASE + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await fetch(BASE + '/server.js')).status, 404);
  assert.equal((await fetch(BASE + '/data/pt.db')).status, 404);
});
