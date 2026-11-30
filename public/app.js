'use strict';
/* PT 예약 센터 - 화면 (회원 / 트레이너 / 관리자). 모든 권한 검사는 서버에서 합니다. */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const val = id => { const e = document.getElementById(id); return e ? e.value : ''; };
const toMin = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const fmtPhone = p => {
  p = String(p || '');
  return p.length === 11 ? p.replace(/(\d{3})(\d{4})(\d{4})/, '$1-$2-$3') : p.length === 10 ? p.replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3') : p;
};
const PAY = '결제는 인포데스크에서 도와드리고 있습니다!!';

let ME = null;
let META = { today: '', minNow: 0, slots: [] };
const V = { tab: '', lg: 'member', signup: false, date: '', cdate: '', tid: '', ctid: '', mid: null, midName: '', slot: '', bf: '', bt: '', edT: null, edM: null, qr: false, qrUrl: '' };
const D = {
  pubTrainers: [], trainers: [], slots: { taken: [], closed: [], busy: [] }, my: { upcoming: [], past: [] },
  notifs: { items: [], unread: 0 }, day: { bookings: [], closed: [] }, sbk: [], aBk: [], aTr: [], aMem: [], search: [], addr: [],
};

let toastTimer;
function toast(m) {
  const t = $('#toast'); t.textContent = m; t.style.display = 'block';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.style.display = 'none'; }, 4200);
}
async function api(method, path, body) {
  const r = await fetch('/api' + path, {
    method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'pt' },
    body: body ? JSON.stringify(body) : undefined,
  });
  let j = {}; try { j = await r.json(); } catch (e) { /* ignore */ }
  if (!r.ok) { const err = new Error(j.error || '요청에 실패했습니다.'); err.status = r.status; throw err; }
  return j;
}
const isPast = (d, t) => d < META.today || (d === META.today && toMin(t) <= META.minNow);
const defaultTab = () => (ME.role === 'member' ? 'book' : ME.role === 'trainer' ? 'cal' : 'list');
const staffTid = () => (ME.role === 'trainer' ? ME.user.id : (V.tab === 'cal' ? V.ctid : V.tid));

/* ---------- 데이터 불러오기 ---------- */
async function refresh(force) {
  if (!ME) return;
  try {
    META = await api('GET', '/meta');
    const r = ME.role, T = V.tab || defaultTab(), jobs = [], before = D.notifs.unread;
    jobs.push(api('GET', '/notifs').then(x => { D.notifs = x; }));
    if (r === 'member') {
      jobs.push(api('GET', '/me').then(x => { ME = x; }));
      if (T === 'book') {
        jobs.push(api('GET', '/trainers').then(x => { D.trainers = x; }));
        if (V.tid) jobs.push(api('GET', `/slots?trainer_id=${V.tid}&date=${V.date}`).then(x => { D.slots = x; }));
      }
      if (T === 'mine') jobs.push(api('GET', '/my/bookings').then(x => { D.my = x; }));
    } else {
      const tid = staffTid();
      if (r === 'admin' && (T === 'cal' || T === 'book')) jobs.push(api('GET', '/trainers').then(x => { D.trainers = x; }));
      if (T === 'cal' && tid) jobs.push(api('GET', `/staff/day?date=${V.cdate}&trainer_id=${tid}`).then(x => { D.day = x; }));
      if (T === 'list') {
        if (r === 'trainer') jobs.push(api('GET', '/staff/bookings').then(x => { D.sbk = x; }));
        else jobs.push(api('GET', '/admin/bookings').then(x => { D.aBk = x; }));
      }
      if (T === 'book' && tid) jobs.push(api('GET', `/slots?trainer_id=${tid}&date=${V.date}`).then(x => { D.slots = x; }));
      if (r === 'admin' && T === 'trs') jobs.push(api('GET', '/admin/trainers').then(x => { D.aTr = x; }));
      if (r === 'admin' && T === 'mems') jobs.push(api('GET', '/admin/members').then(x => { D.aMem = x; }));
      if (r === 'admin' && T === 'set') jobs.push(api('GET', '/admin/addresses').then(x => { D.addr = x.urls; }));
    }
    await Promise.all(jobs);
    if (!force && D.notifs.unread > before && D.notifs.items[0]) toast('🔔 ' + D.notifs.items[0].msg);
  } catch (e) {
    if (e.status === 401) { await toLogin('로그인이 만료되었습니다. 다시 로그인해 주세요.'); return; }
    if (force) toast(e.message);
  }
  render(force);
}
async function toLogin(msg) {
  ME = null; V.tab = ''; V.slot = ''; V.mid = null;
  try { D.pubTrainers = await api('GET', '/public/trainers'); } catch (e) { D.pubTrainers = []; }
  if (msg) toast(msg);
  render(true);
}
async function enter() {
  V.tab = defaultTab(); V.slot = ''; V.date = V.cdate = META.today;
  await refresh(true);
}

/* ---------- 화면 ---------- */
function render(force) {
  const a = document.activeElement;
  if (!force && a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
  $('#app').innerHTML = ME ? main() : loginView();
  if (ME && V.tab === 'set' && V.qr) makeQR();
}
const genderSel = (id, sel) => `<select id="${id}">${['', '여', '남', '기타'].map(g => `<option value="${g}" ${sel === g ? 'selected' : ''}>${g || '선택 안 함'}</option>`).join('')}</select>`;

function loginView() {
  const L = V.lg;
  let f = '';
  if (L === 'member' && !V.signup) {
    f = `<div data-enter="login"><label>연락처</label><input id="l_ph" inputmode="numeric" autocomplete="tel" placeholder="01012345678">
      <label>비밀번호</label><input id="l_pw" type="password" autocomplete="current-password">
      <div class="act"><button class="pri" data-a="login">로그인</button><button data-a="su" data-v="1">처음이신가요? 회원가입</button></div></div>`;
  } else if (L === 'member') {
    f = `<div data-enter="signup"><div class="row"><div><label>이름</label><input id="s_name" autocomplete="name"></div>
      <div><label>연락처</label><input id="s_ph" inputmode="numeric" autocomplete="tel" placeholder="01012345678"></div></div>
      <label>비밀번호 (4자 이상)</label><input id="s_pw" type="password" autocomplete="new-password">
      <div class="row"><div><label>나이</label><input id="s_age" type="number" inputmode="numeric"></div><div><label>성별</label>${genderSel('s_gender', '')}</div></div>
      <label>불편하거나 힘든 운동 / 부위</label><textarea id="s_pain" rows="2" placeholder="예: 오른쪽 어깨가 아파서 팔을 들기 힘들어요"></textarea>
      <label>개선하고 싶은 운동 / 목표</label><textarea id="s_goal" rows="2" placeholder="예: 자세 교정, 체력 향상"></textarea>
      <label style="display:flex;gap:8px;align-items:flex-start;color:var(--tx);margin:6px 0 12px"><input id="s_agree" type="checkbox" style="width:auto;margin:3px 0 0">
        <span>개인정보(이름·연락처·운동 문진 정보) 수집·이용에 동의합니다.<br><span class="mu">예약 관리와 운동 상담 목적으로만 사용하며, 삭제를 요청하시면 파기합니다.</span></span></label>
      <div class="act"><button class="pri" data-a="signup">가입하기</button><button data-a="su" data-v="0">로그인으로</button></div></div>`;
  } else if (L === 'trainer') {
    f = `<div data-enter="login"><label>트레이너</label><select id="l_tr">${D.pubTrainers.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select>${D.pubTrainers.length ? '' : '<div class="mu" style="margin-bottom:8px">등록된 트레이너가 없습니다. 관리자에게 문의해 주세요.</div>'}
      <label>비밀번호</label><input id="l_pw" type="password" autocomplete="current-password">
      <button class="pri" data-a="login">트레이너 로그인</button></div>`;
  } else {
    f = `<div data-enter="login"><label>관리자 인증번호</label><input id="l_code" type="password" autocomplete="current-password">
      <button class="pri" data-a="login">관리자 로그인</button></div>`;
  }
  return `<div class="card login"><h1>🏋️ PT 예약 센터</h1>
    <div class="tabs" style="margin-top:12px">${[['member', '회원'], ['trainer', '트레이너'], ['admin', '관리자']].map(([k, n]) => `<button class="${L === k ? 'on' : ''}" data-a="lg" data-v="${k}">${n}</button>`).join('')}</div>
    ${f}<div class="notice" style="margin:12px 0 0">예약 전 ${PAY}</div></div>`;
}

function main() {
  const r = ME.role, T = V.tab || defaultTab();
  V.tab = T;
  const un = D.notifs.unread, nf = ['nf', '알림' + (un ? ` (${un})` : '')];
  const tabs = r === 'member' ? [['book', '예약'], ['mine', '내 예약'], ['info', '내 정보'], nf]
    : r === 'trainer' ? [['cal', '일정표'], ['list', '예약 목록'], ['book', '예약 잡기'], ['pw', '내 설정'], nf]
      : [['list', '전체 예약'], ['cal', '일정표'], ['book', '예약 잡기'], ['trs', '트레이너'], ['mems', '회원'], ['set', '설정'], nf];
  const name = r === 'admin' ? '관리자' : r === 'trainer' ? ME.user.name + ' 트레이너' : `${ME.user.name} · 잔여 ${ME.user.remaining}회`;
  let h = `<header><h1>🏋️ PT 예약 센터</h1><div class="act"><span class="tag">${esc(name)}</span><button data-a="logout">로그아웃</button></div></header>
    <div class="tabs">${tabs.map(([k, n]) => `<button class="${T === k ? 'on' : ''}" data-a="tab" data-v="${k}">${esc(n)}</button>`).join('')}</div>`;
  if (T === 'book') h += bookPanel();
  if (T === 'mine') h += myBookings();
  if (T === 'info') h += memberInfo();
  if (T === 'cal') h += calView();
  if (T === 'list') h += `<div class="card"><h2>${r === 'admin' ? '전체 예약' : '예약 목록'} (지금 이후)</h2>${staffRows(r === 'admin' ? D.aBk : D.sbk, r === 'admin')}</div>`;
  if (T === 'pw') h += pwCard();
  if (T === 'trs') h += trainersAdmin();
  if (T === 'mems') h += membersAdmin();
  if (T === 'set') h += settingsAdmin();
  if (T === 'nf') h += `<div class="card"><h2>알림</h2>${un ? '<button data-a="readall">모두 읽음</button>' : ''}${D.notifs.items.map(n =>
    `<div class="it"><div>${n.is_read ? '' : '<span class="tag">새 알림</span> '}${esc(n.msg)}<div class="mu">${esc(new Date(n.created_at).toLocaleString('ko-KR'))}</div></div></div>`).join('') || '<div class="mu">알림이 없습니다.</div>'}</div>`;
  return h;
}

/* 예약 */
function slotGrid() {
  const s = D.slots;
  return '<div class="g">' + META.slots.map(t => {
    const taken = s.taken.includes(t), closed = s.closed.includes(t), busy = (s.busy || []).includes(t), past = isPast(V.date, t);
    return `<button class="sl ${taken ? 'bk' : closed || busy ? 'cl' : ''} ${V.slot === t ? 'sel' : ''}" data-a="slot" data-v="${t}" ${taken || closed || busy || past ? 'disabled' : ''}>${t}</button>`;
  }).join('') + '</div>';
}
function searchHtml() {
  return D.search.map(m => `<button data-a="pick" data-v="${m.id}" data-n="${esc(m.name)}">${esc(m.name)} (${esc(m.tail)}) · 잔여 ${m.remaining}회</button>`).join(' ');
}
function bookPanel() {
  const r = ME.role, staff = r !== 'member', tid = r === 'trainer' ? ME.user.id : V.tid;
  if (!staff && ME.user.remaining < 1) {
    return `<div class="card"><h2>남은 횟수가 없습니다</h2><p>예약 전 ${PAY}</p><p class="mu">결제 후 관리자가 횟수를 등록하면 바로 예약하실 수 있습니다.</p></div>`;
  }
  let h = `<div class="card"><h2>예약하기 (15분 단위)</h2><div class="mu" style="margin-bottom:8px">운영시간 06:00~23:00 · 휴무일 없음 · ${PAY}</div>`;
  if (!staff) h += `<div class="mu" style="margin-bottom:8px">남은 횟수 <b>${ME.user.remaining}회</b> · 예약 1건당 1회 차감, 취소하면 복구됩니다</div>`;
  h += '<div class="row">';
  if (r !== 'trainer') h += `<div><label>트레이너</label><select id="tid" data-a="tid"><option value="">선택</option>${D.trainers.map(t => `<option value="${t.id}" ${String(V.tid) === String(t.id) ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></div>`;
  h += `<div><label>날짜</label><input type="date" id="date" data-a="date" min="${META.today}" max="${addDays(META.today, 90)}" value="${V.date}"></div></div>`;
  if (staff) {
    h += `<label>회원 검색 (이름 또는 연락처)</label><input id="msearch" placeholder="이름 또는 번호 일부" autocomplete="off"><div id="sres" class="act" style="margin-bottom:8px">${searchHtml()}</div>`;
    h += V.mid ? `<div style="margin-bottom:8px"><span class="tag">선택한 회원: ${esc(V.midName)}</span></div>` : '';
  }
  const t = D.trainers.find(x => String(x.id) === String(V.tid));
  if (r !== 'trainer' && t) h += `<div class="mu" style="margin-bottom:8px"><b>${esc(t.name)}</b> ${esc(t.bio || '')}\n${esc(t.career || '')}</div>`;
  if (!tid) return h + '<div class="mu">트레이너를 선택하면 시간표가 나타납니다.</div></div>';
  const ready = V.slot && (!staff || V.mid);
  h += slotGrid() + `<div class="mu" style="margin-top:6px">취소선 = 이미 예약됨 · 점선 = 닫힌 시간 또는 내 다른 예약</div>
    <label style="display:block;margin-top:10px">요청사항 (선택)</label><input id="note" maxlength="200" placeholder="예: 어깨 통증 위주로 부탁드려요">
    <button class="pri" data-a="book" ${ready ? '' : 'disabled'}>${ready ? `${V.date} ${V.slot} 예약 확정` : (staff && !V.mid ? '회원과 시간을 선택하세요' : '시간을 선택하세요')}</button></div>`;
  return h;
}
function myBookings() {
  const row = (b, can) => `<div class="it"><div><span class="tag">${b.date} ${b.time}</span> ${esc(b.trainer_name)} 트레이너${b.note ? `<div class="mu">요청: ${esc(b.note)}</div>` : ''}</div>${can ? `<button class="del" data-a="cancel" data-v="${b.id}">취소</button>` : ''}</div>`;
  return `<div class="card"><h2>다가오는 예약</h2>${D.my.upcoming.map(b => row(b, true)).join('') || '<div class="mu">예약이 없습니다.</div>'}</div>
    <div class="card"><h2>지난 예약</h2>${D.my.past.map(b => row(b, false)).join('') || '<div class="mu">지난 예약이 없습니다.</div>'}</div>`;
}
function staffRows(list, showTr) {
  if (!list.length) return '<div class="mu">예약이 없습니다.</div>';
  return list.map(b => `<div class="it"><div><span class="tag">${esc(b.date)} ${esc(b.time)}</span> ${showTr ? esc(b.trainer_name) + ' · ' : ''}<b>${esc(b.member_name)}</b>
    ${b.note ? `<div class="mu">요청: ${esc(b.note)}</div>` : ''}
    <div class="mu">${esc(fmtPhone(b.phone))} · ${esc(b.age || '?')}세 ${esc(b.gender)} · 잔여 ${b.remaining}회\n불편한 운동: ${esc(b.pain || '-')}\n개선 목표: ${esc(b.goal || '-')}</div></div>
    <button class="del" data-a="cancel" data-v="${b.id}">취소</button></div>`).join('');
}

/* 일정표 (트레이너 / 관리자) */
function calView() {
  const adm = ME.role === 'admin', tid = adm ? V.ctid : ME.user.id, day = V.cdate;
  let h = '<div class="card"><h2>일정표 · 시간 열고 닫기</h2><div class="row">';
  if (adm) h += `<div><label>트레이너</label><select id="ctid" data-a="ctid"><option value="">선택</option>${D.trainers.map(t => `<option value="${t.id}" ${String(tid) === String(t.id) ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></div>`;
  h += `<div><label>날짜</label><input type="date" id="cdate" data-a="cdate" value="${day}"></div></div>
    <div class="act" style="margin-bottom:10px"><button data-a="cshift" data-v="-1">◀ 전날</button><button data-a="cshift" data-v="0">오늘</button><button data-a="cshift" data-v="1">다음날 ▶</button></div>`;
  if (!tid) return h + '<div class="mu">트레이너를 선택하면 일정표가 나타납니다.</div></div>';
  const by = {}; D.day.bookings.forEach(b => { by[b.time] = b; });
  h += '<div class="g c">' + META.slots.map(t => {
    const b = by[t], cl = D.day.closed.includes(t);
    return `<button class="sl ${b ? 'bd' : cl ? 'cl' : ''}" data-a="${b ? 'noop' : 'tg'}" data-v="${t}">${t}<small>${b ? esc(b.member_name) : cl ? '닫힘' : '열림'}</small></button>`;
  }).join('') + '</div>';
  h += '<div class="mu" style="margin-top:6px">초록 = 예약됨 · 점선(닫힘) = 회원이 예약할 수 없음 · 칸을 누르면 열림/닫힘이 바뀝니다</div>';
  const opt = (arr, sel) => arr.map(s => `<option ${s === sel ? 'selected' : ''}>${s}</option>`).join('');
  h += `<div class="row" style="margin-top:12px"><div><label>구간 시작</label><select id="bf" data-a="bf">${opt(META.slots, V.bf || META.slots[0])}</select></div>
    <div><label>구간 끝 (미포함)</label><select id="bt" data-a="bt">${opt(META.slots.concat(['23:00']), V.bt || '23:00')}</select></div></div>
    <div class="act"><button class="del" data-a="bulk" data-v="close">구간 닫기</button><button data-a="bulk" data-v="open">구간 열기</button></div>
    <div class="mu" style="margin-top:6px">이미 예약된 시간은 닫기에서 제외됩니다.</div></div>`;
  h += `<div class="card"><h2>${esc(day)} 예약 (${D.day.bookings.length}건)</h2>${staffRows(D.day.bookings, false)}</div>`;
  return h;
}

/* 내 정보 / 비밀번호 */
function memberInfo() {
  const m = ME.user;
  return `<div class="card"><h2>내 정보 / 운동 문진</h2><div class="mu" style="margin-bottom:8px">남은 횟수 <b>${m.remaining}회</b> · ${PAY}</div>
    <div class="row"><div><label>이름</label><input id="p_name" value="${esc(m.name)}"></div><div><label>연락처 (변경 불가)</label><input value="${esc(fmtPhone(m.phone))}" readonly></div></div>
    <div class="row"><div><label>나이</label><input id="p_age" type="number" value="${esc(m.age)}"></div><div><label>성별</label>${genderSel('p_gender', m.gender)}</div></div>
    <label>불편하거나 힘든 운동 / 부위</label><textarea id="p_pain" rows="2">${esc(m.pain)}</textarea>
    <label>개선하고 싶은 운동 / 목표</label><textarea id="p_goal" rows="2">${esc(m.goal)}</textarea>
    <button class="pri" data-a="savep">저장</button></div>${pwCard()}`;
}
const pwCard = () => `<div class="card"><h2>비밀번호 변경</h2><label>현재 비밀번호</label><input id="pw_old" type="password" autocomplete="current-password">
  <label>새 비밀번호 (4자 이상)</label><input id="pw_new" type="password" autocomplete="new-password"><button class="pri" data-a="savepw">변경</button></div>`;

/* 관리자: 트레이너 */
function trainersAdmin() {
  const t = V.edT || {};
  return `<div class="card"><h2>${t.id ? '트레이너 수정' : '트레이너 추가'}</h2>
    <div class="row"><div><label>이름</label><input id="t_name" value="${esc(t.name)}"></div>
    <div><label>로그인 비밀번호 (4자 이상${t.id ? ' · 비우면 기존 유지' : ''})</label><input id="t_pw" type="password" autocomplete="new-password"></div></div>
    <label>소개 / 프로필</label><textarea id="t_bio" rows="2">${esc(t.bio)}</textarea>
    <label>경력 · 이력사항 (줄바꿈으로 구분)</label><textarea id="t_career" rows="4">${esc(t.career)}</textarea>
    <div class="act"><button class="pri" data-a="savetr">${t.id ? '수정 저장' : '추가'}</button>${t.id ? '<button data-a="trnew">취소</button>' : ''}</div></div>
    <div class="card"><h2>트레이너 목록</h2>${D.aTr.map(x => `<div class="it"><div><b>${esc(x.name)}</b><div class="mu">${esc(x.bio || '')}\n${esc(x.career || '')}</div></div>
    <div class="act"><button data-a="edtr" data-v="${x.id}">수정</button><button class="del" data-a="deltr" data-v="${x.id}">삭제</button></div></div>`).join('') || '<div class="mu">등록된 트레이너가 없습니다.</div>'}</div>`;
}

/* 관리자: 회원 */
function membersAdmin() {
  const m = V.edM;
  let h = '';
  if (m) {
    h += `<div class="card"><h2>회원 정보 수정 · ${esc(fmtPhone(m.phone))}</h2>
      <div class="row"><div><label>이름</label><input id="e_name" value="${esc(m.name)}"></div><div><label>새 비밀번호 (비우면 유지)</label><input id="e_pw" type="password" autocomplete="new-password"></div></div>
      <div class="row"><div><label>나이</label><input id="e_age" type="number" value="${esc(m.age)}"></div><div><label>성별</label>${genderSel('e_gender', m.gender)}</div></div>
      <label>불편하거나 힘든 운동 / 부위</label><textarea id="e_pain" rows="2">${esc(m.pain)}</textarea>
      <label>개선하고 싶은 운동 / 목표</label><textarea id="e_goal" rows="2">${esc(m.goal)}</textarea>
      <div class="act"><button class="pri" data-a="savemem">저장</button><button data-a="memcancel">취소</button></div></div>`;
  }
  h += `<div class="card"><h2>회원 목록 <span class="mu">· 결제 확인 후 횟수를 입력해 충전하세요 (차감은 -1)</span></h2>${D.aMem.map(x => `<div class="it"><div>
    <b>${esc(x.name)}</b> <span class="tag">잔여 ${x.remaining}회 / 총 ${x.credits}회</span>
    <div class="mu">${esc(fmtPhone(x.phone))} · ${esc(x.age || '?')}세 ${esc(x.gender)}\n불편한 운동: ${esc(x.pain || '-')}\n개선 목표: ${esc(x.goal || '-')}</div></div>
    <div><div class="act" style="margin-bottom:4px"><input id="c_${x.id}" type="number" placeholder="횟수 (예: 10)" style="width:130px;margin:0"><button data-a="addc" data-v="${x.id}">횟수 적용</button></div>
    <div class="act"><button data-a="edmem" data-v="${x.id}">수정</button><button class="del" data-a="delmem" data-v="${x.id}">삭제</button></div></div></div>`).join('') || '<div class="mu">가입한 회원이 없습니다.</div>'}</div>`;
  return h;
}

/* 관리자: 설정 */
const isLocalHost = () => ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const qrTarget = () => V.qrUrl || (isLocalHost() ? (D.addr[0] || '') : location.origin);
function settingsAdmin() {
  const local = isLocalHost(), target = qrTarget();
  const pick = local && D.addr.length > 1 ? '<div class="act" style="margin-bottom:8px">' + D.addr.map(u => `<button data-a="qrpick" data-v="${esc(u)}" class="${u === target ? 'on' : ''}">${esc(u)}</button>`).join('') + '</div>' : '';
  const note = !local ? '' : D.addr.length
    ? '\n이 컴퓨터를 켜 둔 동안, 같은 와이파이에 연결된 휴대폰에서만 접속됩니다. 와이파이 주소가 바뀌면 QR을 다시 만들어 인쇄하세요.'
    : '\n같은 와이파이 주소를 찾지 못했습니다. 컴퓨터가 와이파이(공유기)에 연결되어 있는지 확인하세요.';
  return `<div class="card" id="qrcard"><h2>회원용 접속 QR</h2><div class="mu" style="margin-bottom:8px">아래 주소로 접속하는 QR입니다. 인포데스크에 인쇄해 두세요.\n<b>${esc(target || '(주소 없음)')}</b>${esc(note)}</div>
    ${pick}<div id="qr">${V.qr || !target ? '' : '<button data-a="qr">QR 만들기</button>'}</div>
    ${V.qr && target ? '<div style="margin-top:8px"><button data-a="print">인쇄</button></div>' : ''}</div>
    <div class="card"><h2>관리자 인증번호 변경</h2><label>현재 인증번호</label><input id="ac_cur" type="password" autocomplete="current-password">
    <label>새 인증번호 (6자 이상)</label><input id="ac_new" type="password" autocomplete="new-password"><button class="pri" data-a="savecode">변경</button></div>`;
}
function makeQR() {
  const el = $('#qr'), target = qrTarget(); if (!el || !target) return;
  const draw = () => { el.innerHTML = ''; new window.QRCode(el, { text: target, width: 200, height: 200 }); };
  if (window.QRCode) return draw();
  const s = document.createElement('script');
  s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';
  s.onload = draw;
  s.onerror = () => { el.textContent = 'QR 만드는 도구를 불러오지 못했습니다(인터넷 연결 필요). 위 주소로 무료 QR 생성 사이트에서 만들어 주세요.'; };
  document.head.appendChild(s);
}

/* ---------- 동작 ---------- */
async function doLogin() {
  let body;
  if (V.lg === 'admin') body = { role: 'admin', secret: val('l_code') };
  else if (V.lg === 'trainer') body = { role: 'trainer', id: Number(val('l_tr')), pw: val('l_pw') };
  else body = { role: 'member', phone: val('l_ph'), pw: val('l_pw') };
  await api('POST', '/login', body);
  ME = await api('GET', '/me');
  await enter();
}
async function doSignup() {
  await api('POST', '/signup', { name: val('s_name'), phone: val('s_ph'), pw: val('s_pw'), age: val('s_age'), gender: val('s_gender'), pain: val('s_pain'), goal: val('s_goal'), agree: !!($('#s_agree') && $('#s_agree').checked) });
  ME = await api('GET', '/me');
  toast('가입되었습니다. 예약 전 ' + PAY);
  await enter();
}
async function doBook() {
  const body = { date: V.date, time: V.slot, note: val('note') };
  if (ME.role === 'member') body.trainer_id = Number(V.tid);
  else { body.member_id = Number(V.mid); if (ME.role === 'admin') body.trainer_id = Number(V.tid); }
  const r = await api('POST', '/bookings', body);
  V.slot = '';
  toast('예약되었습니다' + (ME.role === 'member' ? ` · 남은 횟수 ${r.remaining}회` : ''));
}

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-a]');
  if (!b || /^(SELECT|INPUT|TEXTAREA)$/.test(b.tagName)) return;
  const a = b.dataset.a, v = b.dataset.v;
  let mode = 'ui';
  try {
    switch (a) {
      case 'lg': V.lg = v; V.signup = false; break;
      case 'su': V.signup = v === '1'; break;
      case 'login': await doLogin(); return;
      case 'signup': await doSignup(); return;
      case 'logout': await api('POST', '/logout'); await toLogin(); return;
      case 'tab': V.tab = v; V.slot = ''; V.edT = null; V.edM = null; mode = 'data'; break;
      case 'slot': V.slot = v; break;
      case 'book': await doBook(); mode = 'data'; break;
      case 'cancel': if (!confirm('이 예약을 취소할까요?')) return; await api('DELETE', '/bookings/' + v); toast('예약이 취소되었습니다 (횟수가 복구됩니다)'); mode = 'data'; break;
      case 'pick': V.mid = Number(v); V.midName = b.dataset.n; break;
      case 'savep': { const r = await api('PUT', '/profile', { name: val('p_name'), age: val('p_age'), gender: val('p_gender'), pain: val('p_pain'), goal: val('p_goal') }); ME = { role: 'member', user: r }; toast('저장되었습니다'); break; }
      case 'savepw': await api('PUT', '/password', { old: val('pw_old'), pw: val('pw_new') }); toast('비밀번호가 변경되었습니다'); break;
      case 'readall': await api('POST', '/notifs/read'); mode = 'data'; break;
      case 'cshift': V.cdate = v === '0' ? META.today : addDays(V.cdate, Number(v)); mode = 'data'; break;
      case 'tg': {
        const i = META.slots.indexOf(v), to = META.slots[i + 1] || '23:00';
        await api('POST', '/blocks', { trainer_id: staffTid(), date: V.cdate, from: v, to, closed: !D.day.closed.includes(v) });
        mode = 'data'; break;
      }
      case 'bulk':
        { const r = await api('POST', '/blocks', { trainer_id: staffTid(), date: V.cdate, from: V.bf || META.slots[0], to: V.bt || '23:00', closed: v === 'close' });
          toast((v === 'close' ? '닫았습니다' : '열었습니다') + ` · ${r.changed}칸`); mode = 'data'; break; }
      case 'savetr': {
        const body = { name: val('t_name'), pw: val('t_pw'), bio: val('t_bio'), career: val('t_career') };
        if (V.edT) await api('PUT', '/admin/trainers/' + V.edT.id, body); else await api('POST', '/admin/trainers', body);
        V.edT = null; toast('저장되었습니다'); mode = 'data'; break;
      }
      case 'edtr': V.edT = D.aTr.find(x => String(x.id) === v) || null; break;
      case 'trnew': V.edT = null; break;
      case 'deltr': if (!confirm('이 트레이너를 삭제할까요?')) return; await api('DELETE', '/admin/trainers/' + v); toast('삭제되었습니다'); mode = 'data'; break;
      case 'edmem': V.edM = D.aMem.find(x => String(x.id) === v) || null; break;
      case 'memcancel': V.edM = null; break;
      case 'savemem': await api('PUT', '/admin/members/' + V.edM.id, { name: val('e_name'), pw: val('e_pw'), age: val('e_age'), gender: val('e_gender'), pain: val('e_pain'), goal: val('e_goal') }); V.edM = null; toast('저장되었습니다'); mode = 'data'; break;
      case 'delmem': if (!confirm('이 회원과 예약 내역을 모두 삭제할까요?')) return; await api('DELETE', '/admin/members/' + v); toast('삭제되었습니다'); mode = 'data'; break;
      case 'addc': { const r = await api('POST', `/admin/members/${v}/credits`, { delta: Number(val('c_' + v)) }); toast(`총 ${r.credits}회로 변경되었습니다 (잔여 ${r.remaining}회)`); mode = 'data'; break; }
      case 'savecode': await api('PUT', '/admin/code', { current: val('ac_cur'), next: val('ac_new') }); toast('인증번호가 변경되었습니다'); break;
      case 'qr': V.qr = true; break;
      case 'qrpick': V.qrUrl = v; V.qr = true; break;
      case 'print': window.print(); return;
      case 'noop': return;
      default: return;
    }
  } catch (err) {
    if (err.status === 401 && ME) { await toLogin('로그인이 만료되었습니다. 다시 로그인해 주세요.'); return; }
    toast(err.message);
    if (!ME) return;                                  // 로그인/가입 실패: 입력값 유지
    if ([402, 404, 409].includes(err.status)) mode = 'data'; // 다른 사람이 먼저 예약한 경우 등: 최신 상태로 갱신
    else return;                                      // 입력 오류: 입력값 유지
  }
  if (mode === 'data') await refresh(true); else render(true);
});

document.addEventListener('change', async e => {
  const a = e.target.dataset && e.target.dataset.a;
  if (!a) return;
  const v = e.target.value;
  if (a === 'tid') V.tid = v;
  else if (a === 'ctid') V.ctid = v;
  else if (a === 'date') V.date = v || META.today;
  else if (a === 'cdate') V.cdate = v || META.today;
  else if (a === 'bf') V.bf = v;
  else if (a === 'bt') V.bt = v;
  else return;
  V.slot = '';
  await refresh(true);
});

document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.target.tagName === 'TEXTAREA') return;
  const box = e.target.closest && e.target.closest('[data-enter]');
  if (!box) return;
  const btn = document.querySelector(`[data-a="${box.dataset.enter}"]`);
  if (btn) { e.preventDefault(); btn.click(); }
});

let searchTimer;
document.addEventListener('input', e => {
  if (e.target.id !== 'msearch') return;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    const q = e.target.value.trim();
    try { D.search = q ? await api('GET', '/members/search?q=' + encodeURIComponent(q)) : []; } catch (err) { D.search = []; }
    const el = $('#sres'); if (el) el.innerHTML = searchHtml();
  }, 250);
});

setInterval(() => { if (ME && !document.hidden) refresh(false); }, 15000);
document.addEventListener('visibilitychange', () => { if (ME && !document.hidden) refresh(false); });

(async function boot() {
  try { META = await api('GET', '/meta'); } catch (e) { /* ignore */ }
  V.date = V.cdate = META.today;
  try { ME = await api('GET', '/me'); } catch (e) { ME = null; }
  if (ME) await enter(); else await toLogin();
})();
