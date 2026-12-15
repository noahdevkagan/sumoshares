import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

const { outputFiles } = await build({ entryPoints: ['src/index.ts'], loader: { '.bin': 'binary' }, bundle: true, write: false, format: 'esm' });
const mf = new Miniflare({
  modules: true,
  script: outputFiles[0].text,
  compatibilityDate: '2026-01-01',
  d1Databases: ['DB'],
  r2Buckets: ['DOCS', 'BACKUPS'],
  bindings: {
    APP_NAME: 'Demo',
    APP_URL: 'http://localhost',
    ADMIN_EMAILS: 'you@example.com',
    DEV_SHOW_LINKS: '1',
    SESSION_SECRET: 'demo',
  },
});
const db = await mf.getD1Database('DB');
const today = new Date().toISOString().slice(0, 10);
const file = (name) => new File(['%PDF-1.7\n' + name], name, { type: 'application/pdf' });
const row = (sql) => db.prepare(sql).first();
async function request(url, cookie = '', fields, status = 200) {
  const body = fields && new FormData();
  if (fields) for (const [k, v] of Object.entries(fields)) for (const item of [v].flat()) body.append(k, item);
  const headers = { cookie };
  const form = body && new Response(body);
  if (form) headers['content-type'] = form.headers.get('content-type');
  const response = await mf.dispatchFetch('http://localhost' + url, {
    headers,
    method: body ? 'POST' : 'GET',
    body: form && (await form.arrayBuffer()),
    redirect: 'manual',
  });
  if (response.status !== status)
    assert.fail(`${url} expected ${status}, got ${response.status} ${(await response.text()).slice(0, 300)}`);
  return response;
}
async function login(email) {
  const r = await request('/login', '', { email }, 302);
  const link = new URL(new URL(r.headers.get('location'), 'http://localhost').searchParams.get('dev'));
  return (await request(link.pathname + link.search, '', null, 302)).headers.get('set-cookie').split(';')[0];
}
let admin, holder;
before(async () => {
  for (const file of ['schema.sql', 'seed-demo.sql']) {
    const sql = readFileSync(file, 'utf8')
      .replace(/--[^\n]*/g, '')
      .replace(/\s+/g, ' ');
    for (const statement of sql.split(/(?<=;)\s+(?=CREATE |INSERT |UPDATE )/)) await db.prepare(statement.trim()).run();
  }
  admin = await login('you@example.com');
  holder = await login('employee@example.com');
});
after(() => mf.dispose());

test('legacy placeholder stays out of exports until reviewed, with originals preserved', async () => {
  await db.exec(`UPDATE stakeholders SET address='100 Main St' WHERE id=4`);
  await db.exec(
    `INSERT INTO transactions(security_id,type,quantity,effective_date,note,actor,price) VALUES (4,'exercise',5,'2021-09-10','Imported from Carta (exercise date not in report)','carta-import',2.5)`,
  );
  await db.exec(
    `INSERT INTO transactions(security_id,type,quantity,effective_date,price,fmv) VALUES (6,'exercise',10,'2025-02-01',2,5)`,
  );
  await request('/admin/readiness', holder, null, 403);
  await request('/admin/readiness/diligence', holder, {}, 403);
  await request('/admin/reports/3921.csv?year=2025', holder, null, 403);
  assert.match(await (await request('/admin/readiness', admin)).text(), /Verify exercise date/);
  const url = '/admin/readiness/exercises/1';
  const csv = '/admin/reports/3921.csv?year=2025';
  await request(csv, admin, null, 409);
  await request('/admin/reports/ocf.json', admin, null, 409);
  assert.match(await (await request('/admin/reports/exercises.csv', admin)).text(), /\n,Demo Employee/);
  await request(url, admin);
  const fields = {
    revision: 0,
    verified: 1,
    date: '2025-02-01',
    price: 2.5,
    fmv: 1.75,
    type: 'ISO',
    source: 'Verified statement',
  };
  await request(url, admin, { ...fields, date: '2025-02-30' }, 400);
  await request(url, admin, { ...fields, source: '' }, 400);
  await request(url, admin, fields, 302);
  await request(url, admin, fields, 409);
  const result = await (await request(csv, admin)).text();
  assert.equal(result.split('\n').length, 2);
  assert.match(result, /2025-02-01,2.5,1.75,5/);
  assert.equal((await row('SELECT effective_date FROM transactions WHERE id=1')).effective_date, '2021-09-10');
  assert.equal((await row("SELECT count(*) n FROM audit_log WHERE action='exercise_review'")).n, 1);
  await assert.rejects(db.exec('DELETE FROM exercise_reviews'), /append-only/);
});

test('grant issuance enforces dates, FMV and signed evidence, and keeps consents private', async () => {
  const url = '/admin/securities/new';
  const fields = {
    kind: 'option',
    plan_id: 1,
    stakeholder_id: 4,
    option_type: 'ISO',
    quantity: 20,
    exercise_price: 3,
    issue_date: '2026-01-02',
    board_date: '2026-01-01',
    approved_by: 'Demo signer',
    accepted_at: '2026-01-03',
    agreement: file('signed.pdf'),
    consent: file('secret.pdf'),
  };
  for (const override of [
    { consent: '' },
    { board_date: '' },
    { exercise_price: 2 },
    { issue_date: '2020-01-01', board_date: '2020-01-01' },
  ])
    await request(url, admin, { ...fields, ...override }, 400);
  await db.exec("UPDATE valuations SET expires_on='2026-01-01'");
  await request(url, admin, fields, 400);
  await db.exec("UPDATE valuations SET expires_on='2027-01-01'");
  const result = await request(url, admin, fields, 302);
  const path = result.headers.get('location');
  const grant = path.split('/').pop();
  const doc = await row("SELECT id FROM documents WHERE kind='Board consent'");
  assert.match(await (await request(path, admin)).text(), /secret.pdf/);
  for (const path of ['/me', '/me/grants/' + grant]) {
    const body = await (await request(path, holder)).text();
    assert.doesNotMatch(body, /secret.pdf/);
    assert.match(body, /signed.pdf/);
  }
  await request('/doc/' + doc.id, holder, null, 404);
  assert.match(await (await request('/doc/' + doc.id, admin)).text(), /secret.pdf/);
});

test('signed exercise terms are immutable across settings changes', async () => {
  await db.exec(`INSERT INTO valuations(effective_date,fmv,expires_on) VALUES ('${today}',3,'2099-01-01')`);
  const url = '/me/exercise/4';
  const hash = async () =>
    (await (await request(url, holder)).text()).match(/name="agreement_hash" value="([^"]+)"/)[1];
  const fields = { quantity: 1, signed_name: 'Demo Employee', agree: 1, agreement_hash: await hash() };
  await db.exec("INSERT INTO settings(key,value) VALUES ('exercise_agreement','New terms')");
  await request(url, holder, fields, 409);
  const response = await request(url, holder, { ...fields, agreement_hash: await hash() }, 302);
  await db.exec("UPDATE settings SET value='Different terms' WHERE key='exercise_agreement'");
  assert.match(await (await request(response.headers.get('location'), holder)).text(), /New terms/);
  await request('/admin/exercises/1/paid', admin, { method: 'wire' }, 302);
  const approve = '/admin/exercises/1/approve';
  await request(approve, admin, {}, 400);
  await db.exec("UPDATE valuations SET expires_on='2000-01-01'");
  await request(approve, admin, { exercise_date: today }, 400);
  await db.exec("UPDATE valuations SET expires_on='2099-01-01',fmv=4");
  await request(approve, admin, { exercise_date: today }, 302);
  await request(approve, admin, { exercise_date: today }, 400);
  assert.equal((await row("SELECT fmv FROM exercise_requests WHERE status='approved'")).fmv, 3);
  assert.equal((await row("SELECT fmv FROM transactions WHERE note LIKE 'EX-%'")).fmv, 4);
});

test('bulk upload validates the whole set, exports confidential documents only to admins and copies originals', async () => {
  const url = '/admin/readiness/import';
  const files = ['ES-1__board.pdf', '1__exercise.pdf', 'CS-1__certificate.pdf', '2026-01-01__409a.pdf'].map(file);
  await request(url, admin, { files: [...files, file('missing__grant.pdf')] }, 409);
  assert.equal((await row("SELECT count(*) n FROM documents WHERE owner_type='transaction'")).n, 0);
  await request(url, admin, { files }, 302);
  await request(url, admin, { files }, 409);
  const data = await (await request('/admin/readiness/diligence', admin, {})).json();
  assert.equal(data.documents.filter((d) => d.admin_only).length, 5);
  assert.ok(data.valuations.some((v) => v.document_id));
  assert.equal(data.txs.find((t) => t.id === 1).fmv, 1.75);
  assert.ok(!data.settings);
  await request('/admin/readiness/backup', admin, {}, 302);
  const bucket = await mf.getR2Bucket('BACKUPS');
  const originals = await mf.getR2Bucket('DOCS');
  const { results } = await db.prepare('SELECT * FROM documents').all();
  for (const doc of results) {
    const copy = await bucket.get('documents/' + doc.r2_key);
    assert.equal(await copy.text(), await (await originals.get(doc.r2_key)).text());
  }
});

test('comparison shows differences and records targets in the audit log', async () => {
  const url = '/admin/readiness/compare';
  await request(url, admin, { fullyDiluted: 0 }, 400);
  await request(
    url,
    admin,
    {
      fullyDiluted: 0,
      common: 0,
      preferred: 0,
      optionsOutstanding: 0,
      available: 0,
      certificates: 0,
      grants: 0,
      exercises: 0,
    },
    302,
  );
  assert.match(await (await request('/admin/readiness', admin)).text(), /8 differences/);
  assert.equal((await row("SELECT count(*) n FROM audit_log WHERE action='carta_totals'")).n, 1);
});

test('diligence writer saves every file and withholds the ledger on failure', async () => {
  const { runInNewContext } = await import('node:vm');
  const code = readFileSync('public/diligence.js', 'utf8');
  const files = new Map();
  let click,
    fail = false;
  const button = {
    addEventListener: (_, handler) => {
      click = handler;
    },
  };
  const status = {};
  const folder = {
    name: 'demo',
    getDirectoryHandle: async () => folder,
    getFileHandle: async (name) => ({
      createWritable: async () => {
        const chunks = [];
        return new WritableStream({
          write: (chunk) => chunks.push(chunk),
          close: () => {
            files.set(name, Buffer.concat(chunks).toString());
          },
        });
      },
    }),
  };
  runInNewContext(code, {
    window: { showDirectoryPicker: async () => folder },
    crypto,
    Blob,
    document: { querySelector: (selector) => (selector === '#diligence' ? button : status) },
    fetch: async (url, opts) =>
      fail && url.startsWith('/doc/')
        ? new Response('', { status: 404 })
        : request(url, admin, opts.method === 'POST' ? {} : null),
  });
  await click();
  assert.match(status.textContent, /Saved ledger/);
  const data = JSON.parse(files.get('ledger.json'));
  assert.ok(data.documents.length);
  for (const d of data.documents) assert.equal(files.get(d.path), '%PDF-1.7\n' + d.filename);
  files.clear();
  fail = true;
  await click();
  assert.match(status.textContent, /Incomplete export/);
  assert.ok(!files.has('ledger.json'));
});

test('scheduled backup contains both the original ledger and reviewed evidence', async () => {
  const worker = await mf.getWorker();
  await worker.scheduled({ cron: '0 14 * * *' });
  const bucket = await mf.getR2Bucket('BACKUPS');
  const dump = await (await bucket.get('backups/' + today + '.json')).json();
  assert.equal(dump.exercise_reviews[0].source, 'Verified statement');
  assert.equal(dump.exercise_requests[0].agreement_text, 'New terms');
  assert.equal(dump.transactions[0].effective_date, '2021-09-10');
  assert.ok(dump.documents.length);
});

test('incomplete ISO addresses block filing and appear once per holder across years', async () => {
  await db.exec("UPDATE stakeholders SET address=' TX ' WHERE id=4");
  const page = await (await request('/admin/readiness', admin)).text();
  assert.equal(page.split('/admin/holders/4#mailing-address').length - 1, 1);
  assert.match(page, /Incomplete addresses/);
  await request('/admin/reports/3921.csv?year=2025', admin, null, 409);
  assert.match(await (await request('/me', holder)).text(), /complete your mailing address/);
  await db.exec("UPDATE stakeholders SET address='100 Main St, Austin, TX 78701' WHERE id=4");
  await request('/admin/reports/3921.csv?year=2025', admin);
  assert.doesNotMatch(await (await request('/me', holder)).text(), /complete your mailing address/);
});
