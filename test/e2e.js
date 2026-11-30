'use strict';
// 실제 Chrome 으로 화면을 눌러 보는 종단 테스트 (선택 사항)
// 실행: node test/e2e.js   (playwright 와 Chrome 이 설치되어 있어야 합니다)
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');

const PORT = 4900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
const SHOT = process.env.SHOT_DIR || path.join(os.tmpdir(), 'pt-shots');
fs.mkdirSync(SHOT, { recursive: true });
const tomorrow = new Date(Date.now() + 9 * 3600e3 + 864e5).toISOString().slice(0, 10);

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-e2e-'));
  const srv = spawn('node', [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT, DATA_DIR: dir, ADMIN_CODE: 'admin-e2e-code' }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { if ((await fetch(BASE + '/healthz')).ok) break; } catch (_) {} await new Promise(r => setTimeout(r, 100)); }

  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const mk = async () => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'ko-KR' });
    const page = await ctx.newPage();
    page.on('dialog', d => d.accept());
    const errors = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error' && !/cdnjs|ERR_|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
    page.errors = errors;
    return page;
  };
  const text = async (page) => (await page.locator('#app').innerText());
  const click = (page, txt) => page.locator('button', { hasText: txt }).first().click();
  let step = 0;
  const ok = (m) => console.log(`✔ ${++step}. ${m}`);

  try {
    /* 관리자 */
    const admin = await mk();
    await admin.goto(BASE);
    await admin.waitForSelector('text=PT 예약 센터');
    await click(admin, '관리자');
    await admin.fill('#l_code', 'wrong-code');
    await admin.keyboard.press('Enter');
    await admin.waitForSelector('#toast:visible');
    assert.match(await admin.locator('#toast').innerText(), /올바르지 않습니다/);
    assert.equal(await admin.inputValue('#l_code'), 'wrong-code', '로그인 실패 시 입력값이 유지되어야 함');
    await admin.fill('#l_code', 'admin-e2e-code');
    await admin.keyboard.press('Enter');
    await admin.waitForSelector('text=전체 예약');
    ok('관리자 로그인 (틀린 코드 거부, 입력값 유지, Enter 로 제출)');

    await click(admin, '트레이너');
    await admin.waitForSelector('#t_name');
    await admin.fill('#t_name', '김트레');
    await admin.fill('#t_pw', 'trainer1');
    await admin.fill('#t_bio', '재활 전문');
    await admin.fill('#t_career', '2015~ 필라테스\n2019~ 재활센터');
    await click(admin, '추가');
    await admin.waitForSelector('.it:has-text("김트레")');
    ok('관리자가 트레이너 등록');

    await click(admin, '설정');
    await admin.waitForSelector('#qrcard');
    await click(admin, 'QR 만들기');
    await admin.waitForSelector('#qr');
    ok('설정 화면 / QR 영역 (오프라인이라 QR 라이브러리 로드 실패해도 화면은 정상)');

    /* 회원 가입 */
    const member = await mk();
    await member.goto(BASE);
    await click(member, '처음이신가요');
    await member.fill('#s_name', '홍길동');
    await member.fill('#s_ph', '010-1234-5678');
    await member.fill('#s_pw', 'member1234');
    await member.fill('#s_age', '34');
    await member.selectOption('#s_gender', '남');
    await member.fill('#s_pain', '오른쪽 어깨가 아파요');
    await member.fill('#s_goal', '자세 교정');
    await member.check('#s_agree');
    await click(member, '가입하기');
    await member.waitForSelector('text=남은 횟수가 없습니다');
    assert.match(await text(member), /인포데스크에서 도와드리고 있습니다/);
    await member.screenshot({ path: path.join(SHOT, '1-member-no-credits.png') });
    ok('회원 가입 → 횟수 0이라 결제 안내 문구 표시');

    /* 관리자가 횟수 충전 */
    await click(admin, '회원');
    await admin.waitForSelector('.it:has-text("홍길동")');
    await admin.fill('input[id^="c_"]', '10');
    await click(admin, '횟수 적용');
    await admin.waitForSelector('.tag:has-text("잔여 10회")');
    await admin.screenshot({ path: path.join(SHOT, '2-admin-members.png'), fullPage: true });
    ok('관리자가 결제 후 10회 충전');

    /* 회원 예약 */
    await click(member, '내 정보');
    await click(member, '예약');
    await member.waitForSelector('#tid');
    await member.selectOption('#tid', { label: '김트레' });
    await member.fill('#date', tomorrow);
    await member.waitForSelector('button[data-a="slot"][data-v="10:00"]:not([disabled])');
    await member.locator('button[data-a="slot"][data-v="10:00"]').click();
    await member.fill('#note', '어깨 위주로');
    await member.screenshot({ path: path.join(SHOT, '3-member-booking.png'), fullPage: true });
    await click(member, '예약 확정');
    await member.waitForSelector('#toast:visible');
    assert.match(await member.locator('#toast').innerText(), /예약되었습니다 · 남은 횟수 9회/);
    await member.waitForSelector('button[data-a="slot"][data-v="10:00"][disabled]');
    ok('회원 예약 → 횟수 9회로 차감, 예약한 칸은 즉시 비활성화');

    /* 같은 칸을 다른 회원이 못 잡는지 */
    const member2 = await mk();
    await member2.goto(BASE);
    await click(member2, '처음이신가요');
    await member2.fill('#s_name', '이영희'); await member2.fill('#s_ph', '01099998888'); await member2.fill('#s_pw', 'member5678');
    await member2.check('#s_agree');
    await click(member2, '가입하기');
    await member2.waitForSelector('text=남은 횟수가 없습니다');
    await click(admin, '회원');
    await admin.waitForSelector('.it:has-text("이영희")');
    await admin.locator('.it', { hasText: '이영희' }).locator('input[id^="c_"]').fill('3');
    await admin.locator('.it', { hasText: '이영희' }).locator('button', { hasText: '횟수 적용' }).click();
    await admin.waitForSelector('.it:has-text("이영희") .tag:has-text("잔여 3회")');
    await click(member2, '내 정보'); await click(member2, '예약');
    await member2.waitForSelector('#tid');
    await member2.selectOption('#tid', { label: '김트레' });
    await member2.fill('#date', tomorrow);
    await member2.waitForSelector('button[data-a="slot"][data-v="10:15"]');
    assert.equal(await member2.locator('button[data-a="slot"][data-v="10:00"]').isDisabled(), true);
    ok('다른 회원 화면에서는 같은 시간(10:00)이 예약 불가로 보임');

    /* 트레이너 */
    const trainer = await mk();
    await trainer.goto(BASE);
    await click(trainer, '트레이너');
    await trainer.waitForSelector('#l_tr');
    await trainer.fill('#l_pw', 'trainer1');
    await trainer.keyboard.press('Enter');
    await trainer.waitForSelector('text=일정표 · 시간 열고 닫기');
    await trainer.fill('#cdate', tomorrow);
    await trainer.waitForSelector('button.sl.bd:has-text("홍길동")');
    assert.match(await text(trainer), /오른쪽 어깨가 아파요/);
    assert.match(await text(trainer), /자세 교정/);
    await trainer.screenshot({ path: path.join(SHOT, '4-trainer-calendar.png'), fullPage: true });
    ok('트레이너 일정표에 예약한 회원 이름과 문진(불편한 운동·목표)이 보임');

    await trainer.locator('button[data-a="tg"][data-v="11:00"]').click();
    await trainer.waitForSelector('button[data-a="tg"][data-v="11:00"]:has-text("닫힘")');
    ok('트레이너가 11:00 시간을 닫음');
    await member.reload();
    await member.waitForSelector('#tid');
    await member.selectOption('#tid', { label: '김트레' });
    await member.fill('#date', tomorrow);
    await member.waitForSelector('button[data-a="slot"][data-v="11:00"][disabled]');
    ok('닫은 시간은 회원 화면에서 예약 불가');

    /* 알림 */
    await trainer.waitForSelector('button:has-text("알림 (")');
    ok('트레이너에게 새 예약 알림이 도착');

    /* 취소 → 횟수 복구 */
    await click(member, '내 예약');
    await member.waitForSelector('.it:has-text("김트레 트레이너")');
    await member.locator('button.del', { hasText: '취소' }).click();
    await member.waitForSelector('.it:has-text("김트레 트레이너")', { state: 'detached' });
    await member.waitForSelector('header:has-text("잔여 10회")');
    ok('회원이 예약 취소 → 횟수 10회로 복구');

    /* 권한: 회원 세션으로 관리자 API 직접 호출 */
    const status = await member.evaluate(async () => (await fetch('/api/admin/members', { headers: { 'X-Requested-With': 'pt' } })).status);
    assert.equal(status, 403);
    ok('회원 로그인 상태에서 관리자 데이터 요청 → 서버가 403 으로 거부');

    for (const [n, p] of Object.entries({ admin, member, member2, trainer })) {
      assert.deepEqual(p.errors, [], `${n} 화면에서 자바스크립트 오류: ${p.errors.join(' | ')}`);
    }
    ok('모든 화면에서 자바스크립트 오류 없음');
    console.log('\n스크린샷:', SHOT);
  } finally {
    await browser.close();
    srv.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch(e => { console.error('✘ 실패:', e.message); process.exit(1); });
