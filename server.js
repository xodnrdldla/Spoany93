'use strict';
/**
 * PT 예약 센터 서버 (외부 패키지 없음 · Node 22 이상)
 *  - 회원 / 트레이너 / 관리자 로그인 (서버에서 권한을 직접 검사)
 *  - 15분 단위 예약, 중복 예약은 DB 제약으로 원천 차단
 *  - 횟수제(결제 후 관리자가 충전), 트레이너 시간 열기/닫기, 알림
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const PUBLIC_DIR = path.join(__dirname, 'public');

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(process.env.DB_FILE || path.join(DATA_DIR, 'pt.db'));
db.exec(`
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS trainers(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, pw_hash TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '', career TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS members(
  id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT UNIQUE NOT NULL, name TEXT NOT NULL, pw_hash TEXT NOT NULL,
  age TEXT NOT NULL DEFAULT '', gender TEXT NOT NULL DEFAULT '', pain TEXT NOT NULL DEFAULT '', goal TEXT NOT NULL DEFAULT '',
  credits INTEGER NOT NULL DEFAULT 0, consent_at INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS bookings(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trainer_id INTEGER NOT NULL REFERENCES trainers(id),
  member_id INTEGER NOT NULL REFERENCES members(id),
  date TEXT NOT NULL, time TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
  by_role TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE(trainer_id, date, time),
  UNIQUE(member_id, date, time));
CREATE INDEX IF NOT EXISTS bk_date ON bookings(date);
CREATE TABLE IF NOT EXISTS blocks(
  trainer_id INTEGER NOT NULL, date TEXT NOT NULL, time TEXT NOT NULL,
  PRIMARY KEY(trainer_id, date, time));
CREATE TABLE IF NOT EXISTS notifs(
  id INTEGER PRIMARY KEY AUTOINCREMENT, to_role TEXT NOT NULL, to_id INTEGER NOT NULL,
  msg TEXT NOT NULL, created_at INTEGER NOT NULL, is_read INTEGER NOT NULL DEFAULT 0, dedupe TEXT UNIQUE);
CREATE INDEX IF NOT EXISTS nf_to ON notifs(to_role, to_id);
CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY, role TEXT NOT NULL, uid INTEGER NOT NULL, expires INTEGER NOT NULL);
`);

/* ---------- 작은 도구들 ---------- */
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = (msg, status = 400) => { throw new HttpError(status, msg); };
const get = (sql, ...a) => db.prepare(sql).get(...a);
const all = (sql, ...a) => db.prepare(sql).all(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { try { db.exec('ROLLBACK'); } catch (_) {} throw e; }
}
const S = (v, max) => String(v ?? '').trim().slice(0, max);
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

/* 시간 (한국 시간 기준) */
const SLOTS = [];
for (let m = 360; m < 1380; m += 15) SLOTS.push(String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'));
const END_MARK = '23:00';
const toMin = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const kst = () => {
  const d = new Date(Date.now() + 9 * 3600e3);
  return { date: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
};
const isDate = s => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const isFuture = (d, t) => { const n = kst(); return d > n.date || (d === n.date && toMin(t) > n.min); };
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

/* 비밀번호 (scrypt) */
function hashPw(p) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + crypto.scryptSync(p, salt, 32).toString('hex');
}
function checkPw(p, stored) {
  const [s, h] = String(stored).split(':');
  if (!s || !h) return false;
  const x = crypto.scryptSync(String(p), Buffer.from(s, 'hex'), 32);
  const y = Buffer.from(h, 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
const DUMMY = hashPw('dummy-password');

/* 설정 / 관리자 인증번호 */
const getSet = k => (get('SELECT v FROM settings WHERE k=?', k) || {}).v;
const setSet = (k, v) => run('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, v);
if (!getSet('admin_hash')) {
  let code = process.env.ADMIN_CODE, generated = false;
  if (!code || code.length < 6) { code = String(crypto.randomInt(10000000, 99999999)); generated = true; }
  setSet('admin_hash', hashPw(code));
  if (generated) console.log(`\n[최초 설정] 관리자 인증번호: ${code}\n  (한 번만 표시됩니다. 로그인 후 설정에서 바꾸세요)\n`);
  else console.log('[최초 설정] 환경변수 ADMIN_CODE 로 관리자 인증번호를 설정했습니다.');
}

/* 로그인 시도 제한 */
const fails = new Map();
function rlCheck(k) { const e = fails.get(k); if (e && e.until > Date.now()) bad('시도 횟수를 초과했습니다. 10분 뒤에 다시 시도해 주세요.', 429); }
function rlFail(k) {
  const now = Date.now(); let e = fails.get(k);
  if (!e || e.reset < now) e = { n: 0, reset: now + 600e3, until: 0 };
  e.n++; if (e.n >= 5) e.until = now + 600e3;
  fails.set(k, e);
}
const rlOk = k => fails.delete(k);
const hits = new Map();
function rate(k, max, win) {
  const now = Date.now(); let e = hits.get(k);
  if (!e || e.reset < now) e = { n: 0, reset: now + win };
  e.n++; hits.set(k, e);
  if (e.n > max) bad('요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.', 429);
}
setInterval(() => {
  const now = Date.now();
  for (const [k, e] of fails) if (e.reset < now && e.until < now) fails.delete(k);
  for (const [k, e] of hits) if (e.reset < now) hits.delete(k);
  run('DELETE FROM sessions WHERE expires<?', now);
  run('DELETE FROM blocks WHERE date<?', addDays(kst().date, -1));
}, 3600e3).unref();

/* ---------- 도메인 로직 ---------- */
const remaining = mid => {
  const r = get('SELECT m.credits - (SELECT COUNT(*) FROM bookings b WHERE b.member_id=m.id) AS r FROM members m WHERE m.id=?', mid);
  return r ? Math.max(0, r.r) : 0;
};
const memberSelf = m => ({ id: m.id, name: m.name, phone: m.phone, age: m.age, gender: m.gender, pain: m.pain, goal: m.goal, remaining: remaining(m.id) });
const memberForStaff = m => ({ id: m.id, name: m.name, phone: m.phone, age: m.age, gender: m.gender, pain: m.pain, goal: m.goal, remaining: remaining(m.id) });

const phoneOf = v => { const p = String(v ?? '').replace(/\D/g, ''); if (p.length < 9 || p.length > 13) bad('연락처를 확인해 주세요.'); return p; };
const pwOf = v => { const p = String(v ?? ''); if (p.length < 4 || p.length > 64) bad('비밀번호는 4자 이상 입력해 주세요.'); return p; };
const genderOf = v => (['', '여', '남', '기타'].includes(v) ? v : '');

function notify(role, id, msg, dedupe = null) {
  run('INSERT OR IGNORE INTO notifs(to_role,to_id,msg,created_at,dedupe) VALUES(?,?,?,?,?)', role, id, msg, Date.now(), dedupe);
}
function notifyBooking(type, b, t, m) {
  const msg = `[${type === 'new' ? '예약 완료' : '예약 취소'}] ${b.date} ${b.time} · ${t.name} 트레이너 · ${m.name} 회원`;
  for (const [r, i] of [['member', m.id], ['trainer', t.id], ['admin', 0]]) notify(r, i, msg, `b${b.id}:${type}:${r}:${i}`);
}

function createBooking({ trainerId, memberId, date, time, note, by }) {
  if (!Number.isInteger(trainerId) || !Number.isInteger(memberId)) bad('트레이너와 회원을 선택해 주세요.');
  return tx(() => {
    const t = get('SELECT * FROM trainers WHERE id=? AND active=1', trainerId);
    if (!t) bad('트레이너를 찾을 수 없습니다.', 404);
    const m = get('SELECT * FROM members WHERE id=?', memberId);
    if (!m) bad('회원을 찾을 수 없습니다.', 404);
    if (!isDate(date) || !SLOTS.includes(time)) bad('날짜 또는 시간이 올바르지 않습니다.');
    if (!isFuture(date, time)) bad('지난 시간은 예약할 수 없습니다.');
    if (date > addDays(kst().date, 90)) bad('예약은 90일 이내만 가능합니다.');
    if (get('SELECT 1 FROM blocks WHERE trainer_id=? AND date=? AND time=?', t.id, date, time)) bad('트레이너가 닫아 둔 시간입니다.', 409);
    if (get('SELECT 1 FROM bookings WHERE trainer_id=? AND date=? AND time=?', t.id, date, time)) bad('이미 예약된 시간입니다.', 409);
    if (get('SELECT 1 FROM bookings WHERE member_id=? AND date=? AND time=?', m.id, date, time)) bad('같은 시간에 다른 예약이 있습니다.', 409);
    if (remaining(m.id) < 1) bad('남은 횟수가 없습니다. 결제는 인포데스크에서 도와드리고 있습니다!!', 402);
    const r = run('INSERT INTO bookings(trainer_id,member_id,date,time,note,by_role,created_at) VALUES(?,?,?,?,?,?,?)',
      t.id, m.id, date, time, S(note, 200), by, Date.now());
    const b = { id: Number(r.lastInsertRowid), date, time };
    notifyBooking('new', b, t, m);
    return { id: b.id, remaining: remaining(m.id) };
  });
}

const BK_STAFF_SQL = `
  SELECT b.id, b.date, b.time, b.note, b.trainer_id, b.member_id, t.name AS trainer_name,
         m.name AS member_name, m.phone, m.age, m.gender, m.pain, m.goal,
         MAX(0, m.credits - (SELECT COUNT(*) FROM bookings x WHERE x.member_id=m.id)) AS remaining
  FROM bookings b JOIN trainers t ON t.id=b.trainer_id JOIN members m ON m.id=b.member_id`;

/* ---------- 라우팅 ---------- */
const routes = [];
const route = (method, p, roles, fn) =>
  routes.push({ method, re: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), roles, fn });
const ANY = ['member', 'trainer', 'admin'];
const STAFF = ['trainer', 'admin'];

function startSession(c, role, uid) {
  run('DELETE FROM sessions WHERE expires<?', Date.now());
  const tok = crypto.randomBytes(32).toString('base64url');
  const ttl = role === 'admin' ? 8 * 3600e3 : 14 * 86400e3;
  run('INSERT INTO sessions(token,role,uid,expires) VALUES(?,?,?,?)', sha(tok), role, uid, Date.now() + ttl);
  c.setCookie = `sid=${tok}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(ttl / 1000)}${isHttps(c.req) ? '; Secure' : ''}`;
}
function isHttps(req) {
  return process.env.COOKIE_SECURE === '1' || (TRUST_PROXY && req.headers['x-forwarded-proto'] === 'https');
}
function tidOf(c) {
  if (c.u.role === 'trainer') return c.u.id;
  const id = Number(c.q.trainer_id ?? c.body.trainer_id);
  if (!Number.isInteger(id) || !get('SELECT 1 FROM trainers WHERE id=? AND active=1', id)) bad('트레이너를 선택해 주세요.');
  return id;
}

/* 공개 */
route('GET', '/api/meta', null, () => ({ today: kst().date, minNow: kst().min, slots: SLOTS }));
route('GET', '/api/public/trainers', null, () => all('SELECT id,name FROM trainers WHERE active=1 ORDER BY name'));

route('POST', '/api/signup', null, c => {
  rate('signup|' + c.ip, Number(process.env.SIGNUP_PER_HOUR) || 30, 3600e3);
  const b = c.body, name = S(b.name, 30), phone = phoneOf(b.phone), pw = pwOf(b.pw);
  if (!name) bad('이름을 입력해 주세요.');
  if (b.agree !== true) bad('개인정보 수집·이용에 동의해 주세요.');
  if (get('SELECT 1 FROM members WHERE phone=?', phone)) bad('이미 가입된 연락처입니다. 로그인해 주세요.', 409);
  const r = run('INSERT INTO members(phone,name,pw_hash,age,gender,pain,goal,consent_at,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
    phone, name, hashPw(pw), S(b.age, 3), genderOf(b.gender), S(b.pain, 500), S(b.goal, 500), Date.now(), Date.now());
  startSession(c, 'member', Number(r.lastInsertRowid));
  return { ok: true, role: 'member' };
});

route('POST', '/api/login', null, c => {
  const { role } = c.body;
  if (role === 'admin') {
    const key = 'login|admin|' + c.ip; rlCheck(key);
    if (!checkPw(String(c.body.secret ?? ''), getSet('admin_hash'))) { rlFail(key); bad('인증번호가 올바르지 않습니다.', 401); }
    rlOk(key); startSession(c, 'admin', 0); return { ok: true, role };
  }
  if (role === 'trainer') {
    const id = Number(c.body.id), key = `login|t${id}|${c.ip}`; rlCheck(key);
    const t = get('SELECT * FROM trainers WHERE id=? AND active=1', id);
    const okPw = checkPw(String(c.body.pw ?? ''), t ? t.pw_hash : DUMMY);
    if (!t || !okPw) { rlFail(key); bad('트레이너 또는 비밀번호가 올바르지 않습니다.', 401); }
    rlOk(key); startSession(c, 'trainer', t.id); return { ok: true, role };
  }
  if (role === 'member') {
    const phone = String(c.body.phone ?? '').replace(/\D/g, ''), key = `login|m${phone}|${c.ip}`; rlCheck(key);
    const m = get('SELECT * FROM members WHERE phone=?', phone);
    const okPw = checkPw(String(c.body.pw ?? ''), m ? m.pw_hash : DUMMY);
    if (!m || !okPw) { rlFail(key); bad('연락처 또는 비밀번호가 올바르지 않습니다.', 401); }
    rlOk(key); startSession(c, 'member', m.id); return { ok: true, role };
  }
  bad('로그인 유형이 올바르지 않습니다.');
});

route('POST', '/api/logout', ANY, c => {
  run('DELETE FROM sessions WHERE token=?', c.u.sidHash);
  c.setCookie = `sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${isHttps(c.req) ? '; Secure' : ''}`;
  return { ok: true };
});

route('GET', '/api/me', ANY, c => {
  const u = c.u;
  if (u.role === 'member') return { role: 'member', user: memberSelf(u.user) };
  if (u.role === 'trainer') return { role: 'trainer', user: { id: u.id, name: u.user.name, bio: u.user.bio, career: u.user.career } };
  return { role: 'admin', user: { name: '관리자' } };
});

route('PUT', '/api/password', ['member', 'trainer'], c => {
  const table = c.u.role === 'member' ? 'members' : 'trainers';
  const key = `pw|${c.u.role}${c.u.id}`; rlCheck(key);
  if (!checkPw(String(c.body.old ?? ''), c.u.user.pw_hash)) { rlFail(key); bad('현재 비밀번호가 올바르지 않습니다.', 401); }
  rlOk(key);
  run(`UPDATE ${table} SET pw_hash=? WHERE id=?`, hashPw(pwOf(c.body.pw)), c.u.id);
  return { ok: true };
});

/* 공통(로그인 후) */
route('GET', '/api/trainers', ANY, () => all('SELECT id,name,bio,career FROM trainers WHERE active=1 ORDER BY name'));

route('GET', '/api/slots', ANY, c => {
  const tid = Number(c.q.trainer_id), date = c.q.date;
  if (!isDate(date)) bad('날짜가 올바르지 않습니다.');
  const taken = all('SELECT time FROM bookings WHERE trainer_id=? AND date=?', tid, date).map(r => r.time);
  const closed = all('SELECT time FROM blocks WHERE trainer_id=? AND date=?', tid, date).map(r => r.time);
  const busy = c.u.role === 'member' ? all('SELECT time FROM bookings WHERE member_id=? AND date=?', c.u.id, date).map(r => r.time) : [];
  return { taken, closed, busy }; // 누가 예약했는지는 알려주지 않음
});

route('POST', '/api/bookings', ANY, c => {
  const b = c.body;
  let memberId;
  if (c.u.role === 'member') memberId = c.u.id;
  else memberId = Number(b.member_id);
  const trainerId = c.u.role === 'trainer' ? c.u.id : Number(b.trainer_id);
  return createBooking({ trainerId, memberId, date: b.date, time: b.time, note: b.note, by: c.u.role });
});

route('DELETE', '/api/bookings/:id', ANY, c => tx(() => {
  const b = get('SELECT * FROM bookings WHERE id=?', Number(c.params.id));
  if (!b) bad('예약을 찾을 수 없습니다.', 404);
  const u = c.u;
  const mine = (u.role === 'member' && b.member_id === u.id) || (u.role === 'trainer' && b.trainer_id === u.id) || u.role === 'admin';
  if (!mine) bad('권한이 없습니다.', 403);
  if (u.role !== 'admin' && !isFuture(b.date, b.time)) bad('지난 예약은 취소할 수 없습니다.');
  const t = get('SELECT * FROM trainers WHERE id=?', b.trainer_id), m = get('SELECT * FROM members WHERE id=?', b.member_id);
  run('DELETE FROM bookings WHERE id=?', b.id);
  notifyBooking('cancel', b, t, m);
  return { ok: true, remaining: remaining(m.id) };
}));

route('GET', '/api/notifs', ANY, c => {
  const rows = all('SELECT id,msg,created_at,is_read FROM notifs WHERE to_role=? AND to_id=? ORDER BY id DESC LIMIT 50', c.u.role, c.u.id);
  return { items: rows, unread: rows.filter(r => !r.is_read).length };
});
route('POST', '/api/notifs/read', ANY, c => { run('UPDATE notifs SET is_read=1 WHERE to_role=? AND to_id=?', c.u.role, c.u.id); return { ok: true }; });

/* 회원 */
route('PUT', '/api/profile', ['member'], c => {
  const b = c.body, name = S(b.name, 30);
  if (!name) bad('이름을 입력해 주세요.');
  run('UPDATE members SET name=?,age=?,gender=?,pain=?,goal=? WHERE id=?', name, S(b.age, 3), genderOf(b.gender), S(b.pain, 500), S(b.goal, 500), c.u.id);
  return memberSelf(get('SELECT * FROM members WHERE id=?', c.u.id));
});
route('GET', '/api/my/bookings', ['member'], c => {
  const rows = all(`SELECT b.id,b.date,b.time,b.note,t.name AS trainer_name FROM bookings b JOIN trainers t ON t.id=b.trainer_id WHERE b.member_id=? ORDER BY b.date,b.time`, c.u.id);
  const upcoming = rows.filter(r => isFuture(r.date, r.time));
  const past = rows.filter(r => !isFuture(r.date, r.time)).reverse().slice(0, 20);
  return { upcoming, past, remaining: remaining(c.u.id) };
});

/* 트레이너 · 관리자(트레이너 선택) */
route('GET', '/api/staff/day', STAFF, c => {
  const tid = tidOf(c), date = c.q.date;
  if (!isDate(date)) bad('날짜가 올바르지 않습니다.');
  const bookings = all(BK_STAFF_SQL + ' WHERE b.trainer_id=? AND b.date=? ORDER BY b.time', tid, date);
  const closed = all('SELECT time FROM blocks WHERE trainer_id=? AND date=?', tid, date).map(r => r.time);
  return { bookings, closed };
});
route('GET', '/api/staff/bookings', STAFF, c => {
  const tid = tidOf(c), n = kst();
  return all(BK_STAFF_SQL + ' WHERE b.trainer_id=? AND (b.date>? OR (b.date=? AND b.time>?)) ORDER BY b.date,b.time',
    tid, n.date, n.date, SLOTS.filter(s => toMin(s) <= n.min).pop() || '00:00');
});
route('POST', '/api/blocks', STAFF, c => {
  const tid = tidOf(c), { date, from, to, closed } = c.body;
  if (!isDate(date) || !SLOTS.includes(from) || !(SLOTS.includes(to) || to === END_MARK) || from >= to) bad('구간을 확인해 주세요.');
  let changed = 0;
  tx(() => {
    for (const s of SLOTS.filter(x => x >= from && x < to)) {
      const isBlocked = !!get('SELECT 1 FROM blocks WHERE trainer_id=? AND date=? AND time=?', tid, date, s);
      if (closed) {
        if (isBlocked || get('SELECT 1 FROM bookings WHERE trainer_id=? AND date=? AND time=?', tid, date, s)) continue;
        run('INSERT INTO blocks(trainer_id,date,time) VALUES(?,?,?)', tid, date, s); changed++;
      } else if (isBlocked) { run('DELETE FROM blocks WHERE trainer_id=? AND date=? AND time=?', tid, date, s); changed++; }
    }
  });
  return { changed };
});
route('GET', '/api/members/search', STAFF, c => {
  const q = S(c.q.q, 30);
  if (!q) return [];
  const like = '%' + q.replace(/[%_]/g, '') + '%';
  return all('SELECT id,name,phone FROM members WHERE name LIKE ? OR phone LIKE ? ORDER BY name LIMIT 20', like, like)
    .map(m => ({ id: m.id, name: m.name, tail: m.phone.slice(-4), phone: c.u.role === 'admin' ? m.phone : undefined, remaining: remaining(m.id) }));
});

/* 관리자 */
/* 같은 와이파이(공유기)에서 접속할 수 있는 주소 목록 */
function lanUrls() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal && !i.address.startsWith('169.254.')) out.push(`http://${i.address}:${PORT}`);
    }
  }
  return out;
}
route('GET', '/api/admin/addresses', ['admin'], () => ({ urls: lanUrls() }));

route('GET', '/api/admin/bookings', ['admin'], () => {
  const n = kst();
  return all(BK_STAFF_SQL + ' WHERE (b.date>? OR (b.date=? AND b.time>=?)) ORDER BY b.date,b.time LIMIT 500', n.date, n.date, '00:00');
});

route('GET', '/api/admin/trainers', ['admin'], () => all('SELECT id,name,bio,career FROM trainers WHERE active=1 ORDER BY name'));
route('POST', '/api/admin/trainers', ['admin'], c => {
  const name = S(c.body.name, 30);
  if (!name) bad('이름을 입력해 주세요.');
  const r = run('INSERT INTO trainers(name,pw_hash,bio,career) VALUES(?,?,?,?)', name, hashPw(pwOf(c.body.pw)), S(c.body.bio, 500), S(c.body.career, 2000));
  return { id: Number(r.lastInsertRowid) };
});
route('PUT', '/api/admin/trainers/:id', ['admin'], c => {
  const id = Number(c.params.id), t = get('SELECT * FROM trainers WHERE id=? AND active=1', id);
  if (!t) bad('트레이너를 찾을 수 없습니다.', 404);
  const name = S(c.body.name, 30);
  if (!name) bad('이름을 입력해 주세요.');
  const pw = c.body.pw ? hashPw(pwOf(c.body.pw)) : t.pw_hash;
  run('UPDATE trainers SET name=?,pw_hash=?,bio=?,career=? WHERE id=?', name, pw, S(c.body.bio, 500), S(c.body.career, 2000), id);
  if (c.body.pw) run("DELETE FROM sessions WHERE role='trainer' AND uid=?", id);
  return { ok: true };
});
route('DELETE', '/api/admin/trainers/:id', ['admin'], c => tx(() => {
  const id = Number(c.params.id), n = kst();
  if (!get('SELECT 1 FROM trainers WHERE id=? AND active=1', id)) bad('트레이너를 찾을 수 없습니다.', 404);
  if (get('SELECT 1 FROM bookings WHERE trainer_id=? AND (date>? OR (date=? AND time>=?))', id, n.date, n.date, '00:00'))
    bad('예정된 예약이 있어 삭제할 수 없습니다. 먼저 예약을 취소해 주세요.', 409);
  run('UPDATE trainers SET active=0 WHERE id=?', id);
  run('DELETE FROM blocks WHERE trainer_id=?', id);
  run("DELETE FROM sessions WHERE role='trainer' AND uid=?", id);
  return { ok: true };
}));

route('GET', '/api/admin/members', ['admin'], () =>
  all('SELECT * FROM members ORDER BY name').map(m => ({ ...memberForStaff(m), credits: m.credits })));
route('PUT', '/api/admin/members/:id', ['admin'], c => {
  const id = Number(c.params.id), m = get('SELECT * FROM members WHERE id=?', id);
  if (!m) bad('회원을 찾을 수 없습니다.', 404);
  const b = c.body, name = S(b.name, 30);
  if (!name) bad('이름을 입력해 주세요.');
  const pw = b.pw ? hashPw(pwOf(b.pw)) : m.pw_hash;
  run('UPDATE members SET name=?,age=?,gender=?,pain=?,goal=?,pw_hash=? WHERE id=?', name, S(b.age, 3), genderOf(b.gender), S(b.pain, 500), S(b.goal, 500), pw, id);
  if (b.pw) run("DELETE FROM sessions WHERE role='member' AND uid=?", id);
  return { ok: true };
});
route('POST', '/api/admin/members/:id/credits', ['admin'], c => tx(() => {
  const id = Number(c.params.id), m = get('SELECT * FROM members WHERE id=?', id);
  if (!m) bad('회원을 찾을 수 없습니다.', 404);
  const d = Math.trunc(Number(c.body.delta));
  if (!d || Math.abs(d) > 1000) bad('횟수를 확인해 주세요. (예: 10, 차감은 -1)');
  const total = Math.max(0, m.credits + d);
  run('UPDATE members SET credits=? WHERE id=?', total, id);
  const left = remaining(id);
  notify('member', id, `[횟수 변경] ${d > 0 ? '+' : ''}${d}회 · 남은 횟수 ${left}회`);
  return { credits: total, remaining: left };
}));
route('DELETE', '/api/admin/members/:id', ['admin'], c => tx(() => {
  const id = Number(c.params.id);
  if (!get('SELECT 1 FROM members WHERE id=?', id)) bad('회원을 찾을 수 없습니다.', 404);
  run('DELETE FROM bookings WHERE member_id=?', id);
  run("DELETE FROM notifs WHERE to_role='member' AND to_id=?", id);
  run("DELETE FROM sessions WHERE role='member' AND uid=?", id);
  run('DELETE FROM members WHERE id=?', id);
  return { ok: true };
}));
route('PUT', '/api/admin/code', ['admin'], c => {
  const key = 'code|' + c.ip; rlCheck(key);
  if (!checkPw(String(c.body.current ?? ''), getSet('admin_hash'))) { rlFail(key); bad('현재 인증번호가 올바르지 않습니다.', 401); }
  rlOk(key);
  const next = String(c.body.next ?? '');
  if (next.length < 6 || next.length > 64) bad('새 인증번호는 6자 이상 입력해 주세요.');
  setSet('admin_hash', hashPw(next));
  run("DELETE FROM sessions WHERE role='admin' AND token<>?", c.u.sidHash);
  return { ok: true };
});

/* ---------- HTTP ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const STATIC = { '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css' };

function secHeaders(res) {
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
}
function send(res, status, obj) {
  if (res.headersSent) return;
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let n = 0, tooBig = false; const chunks = [];
    req.on('data', d => { n += d.length; if (n > 100e3) tooBig = true; else chunks.push(d); });
    req.on('end', () => {
      if (tooBig) return reject(new HttpError(413, '요청이 너무 큽니다.'));
      if (!chunks.length) return resolve({});
      try { const j = JSON.parse(Buffer.concat(chunks).toString('utf8')); resolve(j && typeof j === 'object' && !Array.isArray(j) ? j : {}); }
      catch (e) { reject(new HttpError(400, '잘못된 요청 형식입니다.')); }
    });
    req.on('error', reject);
  });
}
function parseCookies(req) {
  const out = {};
  for (const p of String(req.headers.cookie || '').split(';')) {
    const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  }
  return out;
}
function clientIp(req) {
  if (TRUST_PROXY && req.headers['x-forwarded-for']) return String(req.headers['x-forwarded-for']).split(',')[0].trim();
  return req.socket.remoteAddress || '?';
}
function auth(req) {
  const sid = parseCookies(req).sid;
  if (!sid) return null;
  const s = get('SELECT * FROM sessions WHERE token=?', sha(sid));
  if (!s) return null;
  if (s.expires < Date.now()) { run('DELETE FROM sessions WHERE token=?', s.token); return null; }
  if (s.role === 'admin') return { role: 'admin', id: 0, user: { name: '관리자' }, sidHash: s.token };
  if (s.role === 'trainer') { const t = get('SELECT * FROM trainers WHERE id=? AND active=1', s.uid); return t ? { role: 'trainer', id: t.id, user: t, sidHash: s.token } : null; }
  const m = get('SELECT * FROM members WHERE id=?', s.uid);
  return m ? { role: 'member', id: m.id, user: m, sidHash: s.token } : null;
}

const server = http.createServer(async (req, res) => {
  try {
    secHeaders(res);
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (url.pathname.startsWith('/api/')) {
      let hit = null, params = {};
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.re.exec(url.pathname);
        if (m) { hit = r; params = m.groups || {}; break; }
      }
      if (!hit) return send(res, 404, { error: '존재하지 않는 요청입니다.' });
      if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'pt') return send(res, 403, { error: '잘못된 요청입니다.' });
      const body = req.method === 'GET' ? {} : await readBody(req);
      let u = null;
      if (hit.roles) {
        u = auth(req);
        if (!u) return send(res, 401, { error: '로그인이 필요합니다.' });
        if (!hit.roles.includes(u.role)) return send(res, 403, { error: '권한이 없습니다.' });
      }
      const ctx = { req, res, body, q: Object.fromEntries(url.searchParams), params, u, ip: clientIp(req) };
      const out = await hit.fn(ctx);
      if (ctx.setCookie) res.setHeader('Set-Cookie', ctx.setCookie);
      return send(res, 200, out ?? { ok: true });
    }
    const file = STATIC[url.pathname];
    if (!file || req.method !== 'GET') { res.writeHead(404); return res.end('Not found'); }
    const data = fs.readFileSync(path.join(PUBLIC_DIR, file));
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)], 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(e);
    send(res, 500, { error: '서버 오류가 발생했습니다.' });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`PT 예약 센터 실행 중 · 이 컴퓨터에서: http://localhost:${PORT}`);
  const urls = lanUrls();
  if (urls.length) console.log(`같은 와이파이의 휴대폰에서: ${urls.join('  또는  ')}`);
});
