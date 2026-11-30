'use strict';
// 관리자 인증번호를 잊어버렸을 때: node scripts/reset-admin.js 새인증번호
// (서버가 켜져 있어도 됩니다. DATA_DIR / DB_FILE 환경변수는 서버와 같게 지정하세요)
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const code = process.argv[2];
if (!code || code.length < 6) { console.error('사용법: node scripts/reset-admin.js 새인증번호(6자 이상)'); process.exit(1); }
const file = process.env.DB_FILE || path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'pt.db');
const db = new DatabaseSync(file);
db.exec('PRAGMA busy_timeout=5000');
const salt = crypto.randomBytes(16);
const hash = salt.toString('hex') + ':' + crypto.scryptSync(code, salt, 32).toString('hex');
db.prepare('INSERT INTO settings(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run('admin_hash', hash);
db.prepare("DELETE FROM sessions WHERE role='admin'").run();
console.log('관리자 인증번호를 바꿨습니다. 기존 관리자 로그인은 모두 해제되었습니다.');
