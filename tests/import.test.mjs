import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import XLSX from 'xlsx';

test('Carta import preserves quantities without fabricating dates or certificate matches', (t) => {
  mkdirSync('.context/tmp', { recursive: true });
  const dir = mkdtempSync('.context/tmp/import-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function sheet(title, rows) {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), title);
    XLSX.writeFile(wb, dir + '/' + title + '.xlsx');
  }
  const shared = { 'Stakeholder Name': 'Demo', 'Stakeholder ID': 'abc' };
  sheet('Stakeholder Details', [{ ...shared, ID: 'abc' }]);
  sheet('Securities Ledger', [
    {
      ...shared,
      'Security ID': 'ES-1',
      'Security Type': 'Option',
      'Quantity Issued': 100,
      'Quantity Exercised': 30,
      'Quantity Outstanding': 70,
      'Issue Date': '2020-01-01',
      'Exercise Price': 3,
      'Base Award Type': 'ISO',
    },
    {
      ...shared,
      'Security ID': 'CS-1',
      'Security Type': 'Certificate',
      'Quantity Issued': 10,
      'Quantity Outstanding': 10,
      'Issue Date': '2024-02-01',
    },
  ]);
  sheet('Options Exercised', [
    {
      ...shared,
      'Security ID': 'ES-1',
      'Quantity Exercised': 10,
      'Exercise Date': '2025-01-01',
      'Exercise Price': 3,
      'FMV at Time of Exercise': 2,
    },
  ]);
  const sql = execFileSync(process.execPath, ['scripts/import-carta.mjs', dir], { encoding: 'utf8', stdio: 'pipe' });
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(readFileSync('schema.sql', 'utf8') + sql);
  const rows = db.prepare("SELECT * FROM ledger WHERE type='exercise' ORDER BY id").all();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].resulting_security_id, null);
  assert.equal(rows[0].effective_date, '2025-01-01');
  assert.equal(rows[0].fmv, 2);
  assert.equal(rows[1].effective_date, '');
  assert.equal(rows[1].fmv, null);
  assert.equal(rows[1].quantity, 20);
});

test('upgrade restricts historical board consents and identifies unresolved placeholder dates', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE documents(id INTEGER PRIMARY KEY,kind TEXT,owner_type TEXT);
    CREATE TABLE exercise_requests(id INTEGER PRIMARY KEY);
    CREATE TABLE transactions(id INTEGER PRIMARY KEY,quantity INTEGER,security_id INTEGER,type TEXT,effective_date TEXT,
      note TEXT,actor TEXT,price REAL,fmv REAL,resulting_security_id INTEGER,created_at TEXT);
    INSERT INTO documents VALUES(1,'Board consent','security'),(2,'Grant agreement','security'),(3,'409A','company');
    INSERT INTO transactions(id,type,effective_date,note,actor) VALUES(1,'exercise','2020-01-01','Imported from Carta (exercise date not in report)','carta-import');`);
  db.exec(readFileSync('migrations/0002_readiness.sql', 'utf8'));
  assert.deepEqual(
    db
      .prepare('SELECT admin_only FROM documents ORDER BY id')
      .all()
      .map((x) => x.admin_only),
    [1, 0, 1],
  );
  assert.equal(db.prepare('SELECT effective_date FROM ledger').get().effective_date, '');
  assert.equal(db.prepare('SELECT effective_date FROM transactions').get().effective_date, '2020-01-01');
});
