import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import worker from '../src/index';
import { exerciseTax } from '../src/exercise-tax';

// Exercise the Worker routes against the real schema with the subset of D1 used here.
function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync('schema.sql', 'utf8'));
  db.exec(readFileSync('seed-demo.sql', 'utf8'));
  db.exec(`
    INSERT INTO settings VALUES ('company_ein','12-3456789'), ('company_address','123 Demo Rd, Austin, TX 78701');
    UPDATE stakeholders SET address='123 Example St, Austin, TX 78701', termination_date='2026-01-31' WHERE id=4;
    INSERT INTO transactions(security_id,type,quantity,price,fmv,effective_date,note) VALUES
      (4,'exercise',1200,0.1234,3.25,'2026-04-30',NULL),
      (4,'exercise',60,2.50,3.25,'2026-05-01',NULL),
      (6,'exercise',100,2.50,3.25,'2026-06-01',NULL),
      (7,'exercise',158,5.94,NULL,'2026-06-01',NULL),
      (4,'exercise',15,2.50,3.25,'2025-12-31',NULL),
      (4,'exercise',10,2.50,NULL,'2021-09-10','Imported from Carta (exercise date not in report)');
    UPDATE transactions SET actor='carta-import' WHERE id=6;
  `);
  const env = {
    APP_NAME: 'Test', APP_URL: 'http://localhost', SESSION_SECRET: 'test', ADMIN_EMAILS: 'you@example.com', DEV_SHOW_LINKS: '1',
    DB: { batch: statements => statements.map(stmt => stmt.run()), prepare(sql) {
      const stmt = db.prepare(sql);
      return { bind: (...args) => ({
        first: () => stmt.get(...args),
        all: () => ({ results: stmt.all(...args) }),
        run: () => {
          const { lastInsertRowid, changes } = stmt.run(...args);
          return { meta: { last_row_id: lastInsertRowid, changes } };
        },
      }) };
    } },
  };
  async function session(email = 'you@example.com') {
    const token = crypto.randomUUID();
    const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('base64url');
    db.prepare("INSERT INTO login_tokens VALUES(?,?,'2999-01-01',0)").run(hash, email);
    const auth = await worker.fetch(new Request(env.APP_URL + '/auth?token=' + token), env);
    const cookie = auth.headers.get('set-cookie').split(';')[0];
    return (path, form) => worker.fetch(new Request(env.APP_URL + path, {
      headers: { cookie }, method: form ? 'POST' : 'GET', body: form && new URLSearchParams(form),
    }), env);
  }
  return { db, session };
}

const base = '/admin/reports/3921';

test('inclusive calendar months, leap years and special termination cases', () => {
  const status = (date, termination_reason = null) => exerciseTax('ISO',
    { termination_date: '2023-11-30', relationship: 'Ex-Employee', termination_reason }, date).type;
  assert.equal(status('2023-01-01'), 'ISO');
  assert.equal(status('2024-02-29'), 'ISO');
  assert.equal(status('2024-03-01'), 'NSO');
  assert.equal(status('2024-11-30', 'disability'), 'ISO');
  assert.equal(status('2024-12-01', 'disability'), 'NSO');
  assert.equal(status('2024-03-01', 'death'), 'Review');
  assert.equal(status('2024-02-31'), 'Review');
});

test('annual worksheet excludes late, undated and NSO exercises and preserves historical values', async () => {
  const { session } = fixture();
  const get = await session();
  const worksheet = await (await get(base + '/worksheet.csv?year=2026')).text();
  assert.match(worksheet, /2021-09-10,2026-04-30,0.1234,3.25,1200/);
  assert.match(worksheet, /Missing FMV, Mailing address/);
  assert.doesNotMatch(worksheet, /SS-[2356],/);
  assert.match(await (await get(base + '/worksheet.csv?year=2025')).text(), /SS-5,/);
  assert.equal((await get(base + '?year=2026x')).status, 400);
  const payroll = await (await get('/admin/reports/exercises.csv')).text();
  assert.match(payroll, /ES-1,NSO,.*ISO window ended 2026-04-30/);
  assert.match(payroll, /Review,.*Missing exercise date/);
});

test('real IRS PDFs have separate field trees, editable employee TINs and correct boxes', async () => {
  const get = await fixture().session();
  for (const copy of ['B','C']) {
    const res = await get(base + '/1/' + copy + '.pdf' + (copy === 'B' ? '?corrected=1' : ''));
    assert.equal(res.status, 200);
    assert.match(res.headers.get('cache-control'), /no-store/);
    const doc = await PDFDocument.load(await res.arrayBuffer());
    assert.equal(doc.getPageCount(), copy === 'B' ? 2 : 1);
    const fields = doc.getForm().getFields();
    assert.equal(fields.length, 14);
    assert.ok(fields.every(f => f.getName().includes('Copy' + copy + '[0]')));
    assert.equal(fields[0].isChecked(), copy === 'B');
    assert.equal(fields[3].getText(), undefined);
    assert.equal(fields[3].isReadOnly(), false);
    assert.deepEqual(fields.slice(7,13).map(f => f.getText()), ['SS-1','09/10/2021','04/30/2026','0.1234','3.25','1200']);
  }
  for (const id of [2,3,4,6,999]) assert.equal((await get(base + '/' + id + '/B.pdf')).status, 400);
});

test('only admins can see tax reports and record filing', async () => {
  const get = await fixture().session('employee@example.com');
  for (const path of [base, base + '.csv', base + '/1/C.pdf']) assert.equal((await get(path)).status, 403);
  assert.equal((await get(base + '/1/filed', { confirmed: '1' })).status, 403);
});

test('EIN validation precedes writes, redacts audit values and blocks incomplete forms', async () => {
  const { db, session } = fixture();
  const request = await session();
  assert.equal((await request('/admin/settings', { company_ein: '123', company_legal_name: 'Wrong' })).status, 400);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='company_legal_name'").get().value, 'Example Co, Inc.');
  assert.equal((await request('/admin/settings', { company_ein: '987654321' })).status, 302);
  assert.equal(db.prepare("SELECT value FROM settings WHERE key='company_ein'").get().value, '98-7654321');
  assert.doesNotMatch(await (await request('/admin/reports/audit.csv')).text(), /98-7654321|12-3456789/);
  await request('/admin/settings', { company_address: '' });
  assert.equal((await request(base + '/1/B.pdf')).status, 400);
});

test('address checks cover requests, approvals and both profile editors', async () => {
  const { db, session } = fixture();
  const admin = await session();
  const holder = await session('teammate@example.com');
  db.exec("UPDATE valuations SET effective_date='2020-01-01', expires_on='2999-01-01'");
  const profile = { email: 'teammate@example.com', address: '  ' };
  assert.equal((await holder('/me/profile', profile)).status, 400);
  assert.equal((await admin('/admin/holders/6', profile)).status, 400);
  assert.match(await (await holder('/me/exercise/7', { quantity: '1', agree: '1', signed_name: 'Demo' })).text(), /mailing address/);
  db.exec("INSERT INTO exercise_requests(reference,security_id,stakeholder_id,quantity,exercise_price,cost,status,created_at) VALUES('test',7,6,1,5.94,5.94,'paid','2026-01-01')");
  assert.match(await (await admin('/admin/exercises/1/approve', { exercise_date: '2026-01-02' })).text(), /mailing address/);
  assert.equal(db.prepare('SELECT status FROM exercise_requests').get().status, 'paid');
});

test('recording is explicit, rejects stale form data and preserves original filing history', async () => {
  const { db, session } = fixture();
  const request = await session();
  const report = async () => (await request(base + '?year=2026')).text();
  const version = async () => (await report()).match(/name="version" value="([^"]+)"/)[1];
  const record = (hash, previous = '0') => request(base + '/1/filed', { confirmed: '1', version: hash, previous });
  const original = await version();
  assert.equal((await record(original)).status, 302);
  assert.equal((await record(original)).status, 409);
  db.exec("UPDATE stakeholders SET address='New Street, City' WHERE id=4");
  assert.match(await report(), /Changed since filing/);
  assert.equal((await record(original)).status, 409);
  const previous = (await report()).match(/name="previous" value="(\d+)"/)[1];
  assert.equal((await record(await version(), previous)).status, 302);
  assert.deepEqual(db.prepare("SELECT action FROM audit_log WHERE entity='form3921' ORDER BY id").all().map(r => r.action), ['filed','corrected']);
});

test('address audit includes earlier years and excludes late-only and ordinary NSOs', async () => {
  const { db, session } = fixture();
  const admin = await session();
  const report = await (await admin(base + '?year=2025')).text();
  assert.match(report, /Missing ISO mailing addresses across all years \(1\)/);
  assert.match(report, /Demo Teammate/);
  db.exec("UPDATE securities SET option_type='ISO' WHERE id=6; UPDATE stakeholders SET termination_date='2025-01-31' WHERE id=5");
  const holder = await session('former@example.com');
  assert.doesNotMatch(await (await holder('/me')).text(), /required for ISO exercises/);
});

test('transfer year follows the certificate while box 2 keeps the exercise date', async () => {
  const { db, session } = fixture();
  db.exec(`
    INSERT INTO securities (label,kind,stakeholder_id,quantity,issue_date) VALUES('CS-4','share',4,15,'2026-01-02');
    UPDATE transactions SET resulting_security_id=8 WHERE id=5;
  `);
  const admin = await session();
  const csv = await (await admin(base + '/worksheet.csv?year=2026')).text();
  assert.match(csv, /2026,SS-5,.*2025-12-31/);
  assert.doesNotMatch(await (await admin(base + '/worksheet.csv?year=2025')).text(), /SS-5,/);
});

test('approval uses current FMV and tells payroll about late ISO exercises', async t => {
  const { db, session } = fixture();
  const admin = await session();
  const logs = t.mock.method(console, 'log', () => {});
  db.exec(`
    UPDATE valuations SET fmv=4.75, effective_date='2020-01-01', expires_on='2999-01-01';
    UPDATE stakeholders SET termination_date='2024-01-01',address=NULL WHERE id=4;
    INSERT INTO exercise_requests(reference,security_id,stakeholder_id,quantity,exercise_price,cost,fmv,status,created_at)
      VALUES ('test',4,4,1,2.50,2.50,3.00,'paid','2026-01-01');
  `);
  assert.equal((await admin('/admin/exercises/1/approve', { exercise_date: '2026-01-02' })).status, 302);
  assert.equal(db.prepare("SELECT fmv FROM transactions WHERE note='test'").get().fmv, 4.75);
  assert.ok(logs.mock.calls.some(c => /controller@example.com[\s\S]*NSO: run payroll/.test(c.arguments[0])));
  assert.equal(db.prepare('SELECT option_type FROM securities WHERE id=4').get().option_type, 'ISO');
});

test('country-only addresses and uncertain special terminations require review', async () => {
  const { db, session } = fixture();
  const admin = await session();
  db.exec("UPDATE stakeholders SET address='United States' WHERE id=4");
  assert.equal((await admin(base + '/1/B.pdf')).status, 400);
  db.exec("UPDATE securities SET notes='Terminated (Disability)' WHERE id=4");
  assert.match(await (await admin(base + '?year=2026')).text(), /Check the termination reason/);
  assert.doesNotMatch(await (await admin(base + '/worksheet.csv?year=2026')).text(), /SS-1,/);
});

test('Readiness corrections populate both the checked CSV and corrected copy B', async () => {
  const { session } = fixture();
  const admin = await session();
  const csv = base + '.csv?year=2025';
  assert.equal((await admin(csv)).status, 409);
  const review = await admin('/admin/readiness/exercises/6', {
    revision: '0', verified: '1', date: '2025-04-16', price: '2.25', fmv: '3.75', type: 'ISO', source: 'Demo statement',
  });
  assert.equal(review.status, 302);
  assert.match(await (await admin(csv)).text(), /2025-04-16,2.25,3.75,10/);
  const pdf = await admin(base + '/6/B.pdf?corrected=1');
  assert.equal(pdf.status, 200);
  const fields = (await PDFDocument.load(await pdf.arrayBuffer())).getForm().getFields();
  assert.ok(fields[0].isChecked());
  assert.deepEqual(fields.slice(9,13).map(f => f.getText()), ['04/16/2025','2.25','3.75','10']);
});
