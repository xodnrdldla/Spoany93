'use strict';
// 더블클릭 시작 파일(START-Windows.bat / START-Mac.command)이 실행하는 시작 도우미입니다.
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { exec } = require('node:child_process');

const major = Number(process.versions.node.split('.')[0]);
if (major < 22) {
  console.log(`\n Node.js 버전이 낮습니다 (지금 ${process.versions.node}).`);
  console.log(' https://nodejs.org 에서 LTS 버전을 설치한 뒤, 시작 파일을 다시 더블클릭하세요.\n');
  process.exit(1);
}

const PORT = process.env.PORT || 3000;
const dbFile = process.env.DB_FILE || path.join(process.env.DATA_DIR || path.join(__dirname, 'data'), 'pt.db');

function openBrowser() {
  const url = `http://localhost:${PORT}`;
  const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

function launch() {
  console.log('\n PT 예약 센터를 시작합니다.');
  console.log(' 잠시 후 브라우저가 열립니다. 이 검은 창을 닫으면 사이트도 꺼집니다.');
  console.log(' 아래에 나오는 "같은 와이파이의 휴대폰에서" 주소가 회원 접속 주소입니다.\n');
  require('./server.js');
  setTimeout(openBrowser, 2500);
}

if (fs.existsSync(dbFile) || process.env.ADMIN_CODE) {
  launch();
} else {
  // 처음 실행할 때만 관리자 인증번호를 정합니다.
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  console.log('\n 처음 한 번만 관리자 인증번호를 정합니다. (관리자 로그인에 쓰는 번호입니다)');
  const ask = () => rl.question(' 관리자 인증번호 (6자 이상, 예: 123456) : ', ans => {
    const code = String(ans).trim();
    if (code.length < 6) { console.log(' 6자 이상 입력해 주세요.'); return ask(); }
    process.env.ADMIN_CODE = code;
    rl.close();
    launch();
  });
  ask();
}
