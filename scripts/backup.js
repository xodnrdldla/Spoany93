'use strict';
// 데이터 백업: node scripts/backup.js  → backups/pt-날짜.db 파일이 만들어집니다 (서버가 켜져 있어도 안전)
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const file = process.env.DB_FILE || path.join(dataDir, 'pt.db');
const outDir = process.env.BACKUP_DIR || path.join(__dirname, '..', 'backups');
fs.mkdirSync(outDir, { recursive: true });
const stamp = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace(/[-:T]/g, '');
const out = path.join(outDir, `pt-${stamp}.db`);
const db = new DatabaseSync(file);
db.exec('PRAGMA busy_timeout=5000');
db.exec(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
console.log('백업 완료:', out);
