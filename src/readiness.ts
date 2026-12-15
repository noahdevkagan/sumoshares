import { comparison, compareTotals } from './reconcile';
import { actor, dateOk, int, ip, newApp, page, requireAdmin, str, type C } from './app';
import { html } from './views';
import { all, audit, loadLedger, validValuation } from './db';
import { addMonths, fmtDate, fmtInt, today } from './logic';
import { exercises, filingRows, issues, mayBeISO, needsAddress, type Exercise } from './exercises';
import { backupDocuments, backupPrefix } from './backup';
import { bulkForm, importDocuments } from './documents';

export const readiness = newApp();
const home = '/admin/readiness';
readiness.use('/admin/readiness*', async (c, next) => {
  const denied = requireAdmin(c as C);
  if (denied) return denied;
  c.header('Cache-Control', 'private, no-store');
  await next();
});

function exerciseLink(x: Exercise) {
  return html`<a href="${home}/exercises/${x.id}">#${x.id} · ${x.grant_label} · ${x.name}</a>`;
}

readiness.get(home, async (c) => {
  const currentYear = today().slice(0, 4);
  const year = c.req.query('year') || currentYear;
  if (!/^\d{4}$/.test(year) || year > currentYear) return c.text('Choose a valid year.', 400);
  const db = c.env.DB;
  const [rows, securities, vals, docs, current] = await Promise.all([
    exercises(db),
    all(
      db,
      `SELECT s.*, h.name FROM securities s JOIN stakeholders h ON h.id=s.stakeholder_id ORDER BY h.name,s.label`,
    ),
    all(db, 'SELECT * FROM valuations ORDER BY effective_date DESC,id DESC'),
    all(
      db,
      `SELECT d.id,d.filename,d.kind,d.owner_type,d.owner_id,b.copied_at FROM documents d
      LEFT JOIN document_backups b ON b.document_id=d.id AND b.object_key=? || d.r2_key`,
      backupPrefix(c.env),
    ),
    validValuation(db, today()),
  ]);
  const pending = docs.filter((d) => !d.copied_at).length;
  const { relevant, blocked } = filingRows(rows, year);
  const contacts = new Map<number, { holder: Exercise; years: Set<string> }>();
  for (const x of rows) {
    if (!mayBeISO(x) || !needsAddress(x.address)) continue;
    const entry = contacts.get(x.stakeholder_id) ?? { holder: x, years: new Set<string>() };
    entry.years.add(x.year || 'Undated');
    contacts.set(x.stakeholder_id, entry);
  }
  const review = rows.filter((x) => issues(x).length);
  const agreements = rows.filter((x) => !x.has_agreement);
  const linked = new Set(docs.filter((d) => d.owner_type === 'security').map((d) => `${d.owner_id}:${d.kind}`));
  const checks = securities
    .map((s) => {
      const has = (kind: string) => linked.has(`${s.id}:${kind}`);
      const missing = [];
      if (s.kind === 'option') {
        if (!s.board_approval_date) missing.push('Board date');
        if (!s.approved_by || !s.accepted_at) missing.push('Signer details');
        if (!has('Board consent')) missing.push('Board consent');
        if (!has('Grant agreement')) missing.push('Grant agreement');
      } else if (!has('Certificate')) missing.push('Certificate PDF');
      return { s, missing };
    })
    .filter((r) => r.missing.length);
  const dates = new Set([
    ...rows.map((x) => x.effective_date),
    ...securities.filter((s) => s.kind === 'option').map((s) => s.issue_date),
  ]);
  const gaps = [...dates].filter(
    (date) =>
      date && !vals.some((v) => v.effective_date <= date && (v.expires_on || addMonths(v.effective_date, 12)) >= date),
  );
  const missingReports = vals.filter((v) => !v.document_id);
  const metrics = [
    ['Exercise reviews', review.length, 'exercises'],
    ['Incomplete addresses', contacts.size, 'addresses'],
    ['Missing exercise agreements', agreements.length, 'agreements'],
    ['Incomplete securities', checks.length, 'securities'],
    ['Files awaiting backup', pending, 'backup'],
  ] as const;
  const body = html`<h1>Compliance &amp; readiness</h1>
    ${c.req.query('imported') ? html`<div class="banner info">Imported ${c.req.query('imported')} private documents.</div>` : ''}
    <div class="grid">${metrics.map(([label, n, id]) => html`<a class="card stat" href="#${id}"><div class="label">${label}</div><div class="value">${fmtInt(n)}</div></a>`)}</div>
    <h2>Cap table reconciliation</h2>${await comparison(c)}
    <h2>Form 3921 inputs</h2>
    <div class="card"><form class="row" method="get"><label>Reporting year<input type="number" min="1900" max="${currentYear}" name="year" required value="${year}"></label>
      <button class="btn">Check year</button>
      <a class="btn" href="/admin/reports/3921?year=${year}">Prepare PDFs and track filings</a>
      ${
        blocked.length
          ? html`<strong>${blocked.length} records need review</strong>`
          : relevant.length
            ? html`<a class="btn primary" href="/admin/reports/3921.csv?year=${year}">Download ${year} CSV · ${relevant.length} exercises</a>`
            : 'No ISO exercises for this year.'
      }</form>
      <p class="small muted">Unknown dates can affect every year. Have your filer verify reportable transfers, add tax IDs securely, file with the IRS and deliver employee copies. Keep SSNs out of SumoShares.</p>
      ${blocked.map((x) => html`<div>${exerciseLink(x)} · ${issues(x).join(', ')} ${needsAddress(x.address) || !x.name.trim() ? html`<a href="/admin/holders/${x.stakeholder_id}">Complete name and address</a>` : ''}</div>`)}
    </div>
    <h2 id="addresses">ISO mailing addresses · all years</h2>
    ${contacts.size ? html`<p class="small muted">Use the latest verified mailing address from payroll or the holder. Holders can also update their address under My equity → Profile.</p>
      <div class="scroll"><table><thead><tr><th>Holder</th><th>Exercise years</th><th>Address</th><th>Action</th></tr></thead>
      <tbody>${[...contacts.values()].reverse().map(({holder,years})=>html`<tr>
        <td>${holder.name}</td><td>${[...years].join(', ')}</td>
        <td>${holder.address?.trim() ? 'Incomplete' : 'Missing'}</td>
        <td><a href="/admin/holders/${holder.stakeholder_id}#mailing-address">Update address</a></td></tr>`)}</tbody></table></div>` : 'No blank or abbreviated addresses detected.'}
    <h2 id="exercises">Exercise reviews · all years</h2>
    ${
      review.length
        ? html`<div class="scroll"><table><thead><tr><th>Transaction and holder</th><th>Date</th><th>Price</th><th>FMV</th><th>Review</th></tr></thead>
    <tbody>${review.map((x) => html`<tr><td>${exerciseLink(x)}</td><td>${x.effective_date || 'Unknown'}</td><td>${x.price ?? '—'}</td><td>${x.fmv ?? '—'}</td><td>${issues(x).join(', ')}</td></tr>`)}</tbody></table></div>`
        : 'No flagged exercises.'
    }
    ${
      rows.length
        ? html`<details class="card"><summary>All ${rows.length} exercises and past reviews</summary>
    ${rows.map((x) => html`<div>${exerciseLink(x)} · ${x.effective_date || 'Unknown date'} · ${x.tax.type} · ${x.quantity} shares${x.review_id ? ' · Reviewed' : ''}</div>`)}</details>`
        : ''
    }
    <h2>409A history</h2><div class="card">
      ${current ? `Current valuation effective ${current.effective_date}.` : 'No valid current valuation.'}
      <a href="/admin/valuations">Manage valuations</a>
      ${missingReports.length ? html`<p>Missing report PDFs · ${missingReports.map((v) => v.effective_date).join(', ')}</p>` : ''}
      ${gaps.length ? html`<details><summary>${gaps.length} grant or exercise dates without valuation coverage</summary>${gaps.sort().join(', ')}</details>` : ''}
      <p class="small muted">Compare against the complete Carta valuation list. Date coverage alone cannot confirm that every historical report was imported.</p>
    </div>
    <h2>Supporting documents</h2>${bulkForm}
    <details class="card" id="agreements"><summary>${agreements.length} exercises without signed text or a linked agreement</summary>
    ${agreements.map((x) => html`<div>${exerciseLink(x)} · ${x.effective_date || 'Unknown date'} · ${x.quantity} shares</div>`)}</details>
    <details class="card" id="securities"><summary>${checks.length} securities missing records</summary>
    <p class="small muted">Check original signed copies and approvals. Document labels alone do not verify signatures.</p>
    ${checks.map(({ s, missing }) => html`<p><a href="/admin/securities/${s.id}">${s.label} · ${s.name}</a> · ${missing.join(', ')} <a href="/admin/securities/${s.id}#upload">Upload</a></p>`)}</details>
    <h2 id="backup">Backup and diligence</h2>
    <div class="card">
    <p>${docs.length - pending} of ${docs.length} document copies recorded. ${c.env.BACKUPS ? 'Separate backup binding enabled.' : 'Copies share the original bucket. Configure BACKUPS for independent storage.'}</p>
    ${
      pending
        ? html`<details><summary>View ${pending} pending files</summary>${docs.filter((d) => !d.copied_at).map((d) => html`<p><a href="/doc/${d.id}">#${d.id} · ${d.filename}</a></p>`)}</details>
    <form method="post" action="${home}/backup"><button class="btn">Back up next ${Math.min(10, pending)} files</button></form>`
        : ''
    }
    <p>Compare <a href="/admin/reports/captable.csv">cap table totals</a> and <a href="/admin/reports/options.csv">grants</a> against Carta, then test restoring the database and files.</p>
    <p class="small muted">The export includes confidential board materials and all stored documents. Review and redact before sharing. A complete folder includes ledger.json.</p>
    <button type="button" class="btn" id="diligence">Save diligence folder</button> <span id="progress" role="status"></span>
    <script src="/diligence.js" defer></script></div>`;
  return page(c, 'Readiness', body, home);
});

readiness.post(home + '/compare', compareTotals);
readiness.post(home + '/import', importDocuments);
readiness.post(home + '/backup', async (c) => {
  await backupDocuments(c.env);
  return c.redirect(home + '#backup');
});

readiness.post(home + '/diligence', async (c) => {
  const db = c.env.DB;
  const [ledger, valuations, documents, signedExercises, reviews, history] = await Promise.all([
    loadLedger(db),
    all(db, 'SELECT * FROM valuations'),
    all(db, 'SELECT id,filename,owner_type,owner_id,kind,admin_only,uploaded_at FROM documents ORDER BY id'),
    all(
      db,
      `SELECT reference,security_id,stakeholder_id,quantity,exercise_price,signed_name,signed_at,agreement_text,status,certificate_security_id FROM exercise_requests`,
    ),
    all(db, 'SELECT * FROM exercise_reviews'),
    all(
      db,
      `SELECT at,actor,action,entity,entity_id,before_json,after_json FROM audit_log
      WHERE entity IN ('security','transaction','exercise_request','document','valuation','plan') ORDER BY id`,
    ),
  ]);
  await audit(db, actor(c), 'diligence_requested', 'documents', null, null, { count: documents.length }, ip(c));
  return c.json({
    generatedAt: new Date().toISOString(),
    ...ledger,
    valuations,
    signedExercises,
    reviews,
    history,
    documents: documents.map((d) => ({
      ...d,
      path: `${d.id}-${d.filename.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-150)}`,
    })),
  });
});

const reviewPath = home + '/exercises/:id';
readiness.get(reviewPath, async (c) => {
  const id = int(c.req.param('id'));
  const db = c.env.DB;
  const x = (await exercises(db)).find((r) => r.id === id);
  if (!x) return c.notFound();
  const docs = await all(db, `SELECT id,filename FROM documents WHERE owner_type='transaction' AND owner_id=?`, id);
  const history = await all(db, 'SELECT * FROM exercise_reviews WHERE transaction_id=? ORDER BY id DESC', id);
  return page(
    c,
    'Review exercise',
    html`<p><a href="${home}">← Readiness</a></p>
    <h1>Exercise #${id} · ${x.name}</h1>
    <p><a href="/admin/securities/${x.security_id}">${x.grant_label}</a> · granted ${fmtDate(x.grant_date)} · ${fmtInt(x.quantity)} shares · ${x.certificate || 'No linked certificate'}</p>
    ${docs.map((d) => html`<p><a href="/doc/${d.id}">${d.filename}</a></p>`)}
    <p><a href="${home}#upload">Import ${id}__exercise.pdf</a></p>
    <form class="stack card" method="post">
      <input type="hidden" name="revision" value="${x.review_id || 0}">
      <p>Check the original exercise record and valuation. A lower FMV than the strike can be confirmed. If this row combines multiple exercises, reconcile the individual events before continuing.</p>
      <label>Exercise date<input type="date" min="${x.grant_date}" max="${today()}" name="date" value="${x.effective_date}" required></label>
      <label>Type at exercise<select name="type" required>${['ISO', 'NSO'].map((t) => html`<option ${t === x.option_type ? 'selected' : ''}>${t}</option>`)}</select></label>
      <label>Price per share<input type="number" step="any" min="0" name="price" value="${x.price ?? ''}" required></label>
      <label>FMV per share at exercise<input type="number" step="any" min="0" name="fmv" value="${x.fmv ?? ''}" required></label>
      <label>Supporting record and reason for review<textarea name="source" required maxlength="500"></textarea></label>
      <label class="row"><input type="checkbox" name="verified" value="1" required>I verified one exercise for this quantity.</label>
      <button class="btn primary">Save verified record</button>
    </form>
    <h2>Review history</h2>
    ${history.map((r) => html`<p>${r.reviewed_at} UTC · ${r.reviewer} · ${r.option_type} · ${r.effective_date} · strike ${r.price} · FMV ${r.fmv} · ${r.source}</p>`)}`,
    home,
  );
});

readiness.post(reviewPath, async (c) => {
  const id = int(c.req.param('id'));
  const db = c.env.DB;
  const x = (await exercises(db)).find((r) => r.id === id);
  if (!x) return c.notFound();
  const f = await c.req.parseBody();
  if (Number(f.revision) !== (x.review_id || 0)) return c.text('This review changed. Reload before saving.', 409);
  const source = str(f.source);
  const update = { effective_date: str(f.date), price: Number(f.price), fmv: Number(f.fmv), option_type: str(f.type) };
  if (
    !source ||
    source.length > 500 ||
    f.verified !== '1' ||
    !str(f.price) ||
    !Number.isFinite(update.price) ||
    !Number.isFinite(update.fmv) ||
    issues({ ...x, ...update, review_id: 1, type_uncertain: 0 }).length
  )
    return c.text('Verify date, type, values, source and quantity.', 400);
  const result = await db.batch([
    db
      .prepare(
        `INSERT INTO exercise_reviews(transaction_id,effective_date,price,fmv,option_type,source,reviewer)
      SELECT ?,?,?,?,?,?,? WHERE (SELECT coalesce(max(id),0) FROM exercise_reviews WHERE transaction_id=?)=?`,
      )
      .bind(
        id,
        update.effective_date,
        update.price,
        update.fmv,
        update.option_type,
        source,
        actor(c),
        id,
        x.review_id || 0,
      ),
    db
      .prepare(
        `INSERT INTO audit_log(actor,action,entity,entity_id,before_json,after_json,ip)
      SELECT ?,'exercise_review','transaction',?,?,?,? WHERE changes()=1`,
      )
      .bind(
        actor(c),
        id,
        JSON.stringify({ effective_date: x.effective_date, price: x.price, fmv: x.fmv, option_type: x.option_type }),
        JSON.stringify({ ...update, source }),
        ip(c),
      ),
  ]);
  if (!result[0].meta.changes) return c.text('Review changed. Reload before saving.', 409);
  return c.redirect(home + '?year=' + update.effective_date.slice(0, 4));
});
