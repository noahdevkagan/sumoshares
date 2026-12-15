// Per-grant detail view (Carta parity): details, post-termination periods, exercises, vesting, approvals, documents.
// Shared by the holder page (/me/grants/:id) and the admin security page (/admin/securities/:id).
import { html } from './views';
import { all, one } from './db';
import {
  optionBalance, optionDeadline, vestingRows, vestingSummary, ptePeriods, pteLabel, PTE_REASONS, today,
  fmtInt, fmtUsd, fmtDate, type Security, type Stakeholder, type Plan, type Tx,
} from './logic';

/** Plan documents every logged-in holder can see. 409A reports are owner_type 'company' with kind '409A', so they are excluded. */
export const PLAN_DOC_KINDS = ['Equity Incentive Plan', 'Form of Option Agreement', 'Form of Exercise Agreement'];
const kindList = PLAN_DOC_KINDS.map((k) => `'${k.replace(/'/g, "''")}'`).join(',');
export const PLAN_DOC_SQL = `(owner_type='plan' OR (owner_type='company' AND kind IN (${kindList})))`;

export type Doc = { admin_only: number; id: number; owner_type: string; owner_id: number | null; kind: string | null; filename: string; uploaded_at: string };

/** Company/plan documents visible to holders. Company-level plan docs always show; plan-level docs only for the given plans.
 *  Pass 'all' (admin settings) for every plan's docs. A grant with a null plan_id sees company-level docs only. */
export async function planDocs(db: D1Database, planIds: (number | null | undefined)[] | 'all'): Promise<Doc[]> {
  if (planIds === 'all') return all<Doc>(db, `SELECT * FROM documents WHERE ${PLAN_DOC_SQL} ORDER BY uploaded_at DESC, id DESC`);
  const ids = [...new Set(planIds.filter((x): x is number => x != null))];
  const inPlans = ids.length ? ` OR (owner_type='plan' AND owner_id IN (${ids.map(() => '?').join(',')}))` : '';
  return all<Doc>(db, `SELECT * FROM documents WHERE ${PLAN_DOC_SQL} AND admin_only=0 AND (owner_type='company'${inPlans}) ORDER BY uploaded_at DESC, id DESC`, ...ids);
}

/** True if a holder may download this document because it's a plan document. */
export const isPlanDoc = (d: { owner_type: string; kind: string | null }) =>
  d.owner_type === 'plan' || (d.owner_type === 'company' && PLAN_DOC_KINDS.includes(d.kind || ''));

/** Plan docs as label -> links, newest first within each kind, then any other plan docs. */
export function planDocsList(docs: Doc[]) {
  const known = PLAN_DOC_KINDS.map((k) => ({ kind: k, docs: docs.filter((d) => d.kind === k) }));
  const other = docs.filter((d) => !PLAN_DOC_KINDS.includes(d.kind || ''));
  return html`<table><tbody>
    ${known.map((r) => html`<tr><td style="width:40%">${r.kind}</td><td>${r.docs.length ? r.docs.map((d, i) => html`${i ? html`<br>` : ''}<a href="/doc/${d.id}">${d.filename}</a>${i ? html` <span class="small muted">(earlier version)</span>` : ''}`) : html`<span class="muted">Not uploaded yet</span>`}</td></tr>`)}
    ${other.map((d) => html`<tr><td>${d.kind || 'Plan document'}</td><td><a href="/doc/${d.id}">${d.filename}</a></td></tr>`)}
  </tbody></table>`;
}

export async function loadGrant(db: D1Database, secId: number, admin = false) {
  const s = await one<Security>(db, `SELECT * FROM securities WHERE id=? AND kind='option'`, secId);
  if (!s) return null;
  const [h, plan, txs, reqs, grantDocs, pdocs] = await Promise.all([
    one<Stakeholder>(db, 'SELECT * FROM stakeholders WHERE id=?', s.stakeholder_id),
    s.plan_id ? one<Plan>(db, 'SELECT * FROM plans WHERE id=?', s.plan_id) : Promise.resolve(null),
    all<Tx & { res_label?: string }>(db, 'SELECT t.*, r.label res_label FROM ledger t LEFT JOIN securities r ON r.id=t.resulting_security_id WHERE t.security_id=? ORDER BY t.effective_date, t.id', secId),
    all<any>(db, 'SELECT e.*, c.label cert_label FROM exercise_requests e LEFT JOIN securities c ON c.id=e.certificate_security_id WHERE e.security_id=? ORDER BY e.id', secId),
    all<Doc>(db, `SELECT * FROM documents WHERE owner_type='security' AND owner_id=? AND (admin_only=0 OR ?=1) ORDER BY uploaded_at DESC`, secId, Number(admin)),
    planDocs(db, [s.plan_id]),
  ]);
  return { s, h: h!, plan, txs, reqs, grantDocs, pdocs };
}
export type GrantData = NonNullable<Awaited<ReturnType<typeof loadGrant>>>;

const notRecorded = html`<span class="muted">Not recorded</span>`;
const section = (id: string, title: string, body: unknown) => html`<section id="${id}" class="grant-sec"><h2>${title}</h2>${body}</section>`;
const kvTable = (rows: [string, unknown][]) => html`<table class="kvt"><tbody>${rows.map(([k, v]) => html`<tr><th scope="row">${k}</th><td>${v}</td></tr>`)}</tbody></table>`;

export function grantStatus(d: GrantData) {
  const b = optionBalance(d.s, d.txs, today(), d.h.termination_date);
  const dl = optionDeadline(d.s);
  if (b.outstanding === 0) return b.exercised === b.granted ? 'Fully exercised' : b.exercised ? 'Partly exercised, rest closed' : 'Closed';
  if (dl && dl < today()) return 'Expired';
  return 'Outstanding';
}

/** The grant detail sections. `admin` adds which values are grant overrides. */
export function grantSections(d: GrantData, opts: { admin?: boolean } = {}) {
  const { s, h, plan } = d;
  const t = today();
  const b = optionBalance(s, d.txs, t, h.termination_date);
  const dl = optionDeadline(s);
  const status = grantStatus(d);
  const pte = ptePeriods(s, plan);
  const vs = vestingSummary(s);
  const rows = vestingRows(s, d.txs, t, h.termination_date);
  const scheduled = rows.filter((r) => r.status === 'Vested').reduce((a, r) => Math.max(a, r.cumulative), 0);
  const overrideNote = s.vest_override_vested != null && s.vest_months && b.vested > scheduled
    ? html`<div class="banner info small">Vested count imported from Carta: <strong>${fmtInt(b.vested)}</strong> (custom schedule). Balances use that number; the table below shows the standard schedule.</div>` : '';
  const closed = b.forfeited + b.expired + b.canceled;
  const pct = b.granted ? Math.round((b.vested / b.granted) * 1000) / 10 : 0;

  // Exercises: requests made in the app, plus exercises recorded without a request (imported from Carta)
  const refs = new Set(d.reqs.map((e: any) => e.reference));
  const txEx = d.txs.filter((x) => x.type === 'exercise');
  const imported = txEx.filter((x) => !refs.has(x.note || ''));
  const exRows = [
    ...d.reqs.map((e: any) => {
      const tx = txEx.find((x) => x.note === e.reference);
      return { date: tx?.effective_date || (e.created_at || '').slice(0, 10), ref: e.reference, qty: e.quantity, price: tx?.price ?? e.exercise_price, cost: tx?.price != null ? tx.price * e.quantity : e.cost, fmv: tx?.fmv ?? e.fmv, status: e.status as string, certId: e.certificate_security_id, cert: e.cert_label };
    }),
    ...imported.map((x) => ({ date: x.effective_date, ref: '', qty: x.quantity, price: x.price, cost: x.price != null ? Math.round(x.price * x.quantity * 100) / 100 : null, fmv: x.fmv, status: 'approved', certId: x.resulting_security_id, cert: x.res_label })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const exStatus: Record<string, string> = { requested: 'Awaiting payment', paid: 'Paid, awaiting approval', approved: 'Shares issued', canceled: 'Canceled' };

  return html`
  <nav class="chips noprint grant-nav">${[['details', 'Details'], ['exercise-periods', 'Exercise periods'], ['exercises', 'Exercises'], ['vesting', 'Vesting schedule'], ['approvals', 'Approvals'], ['documents', 'Documents and notes']].map(([id, l]) => html`<a class="chip" href="#${id}">${l}</a>`)}</nav>

  ${section('details', 'Details', kvTable([
    ['Holder', html`${h.name}${h.email ? html` <span class="muted">· ${h.email}</span>` : ''}`],
    ['Status', html`<span class="pill ${status === 'Outstanding' ? 'good' : status === 'Expired' ? 'bad' : ''}">${status}</span>`],
    ['Grant', s.label],
    ['Type', s.option_type === 'ISO' ? 'ISO (incentive stock option)' : s.option_type === 'NSO' ? 'NSO (non-qualified stock option)' : (s.option_type || '')],
    ['Original quantity', `${fmtInt(s.quantity)} options`],
    ['Vested', `${fmtInt(b.vested)} options (${pct}%)`],
    ['Exercised quantity', `${fmtInt(b.exercised)} options`],
    ['Remaining quantity', `${fmtInt(b.outstanding)} options`],
    ['Forfeited, expired or canceled', `${fmtInt(closed)} options`],
    ['Exercise price', `${fmtUsd(s.exercise_price)} (USD)`],
    ['Grant date', fmtDate(s.issue_date)],
    ['Issued from', plan?.name || ''],
    ['Expiration of option grant', fmtDate(s.expiration_date)],
    // optionDeadline = the earlier of the post-termination deadline and expiration.
    ...(s.exercise_deadline && dl ? [['Post-termination exercise deadline', html`<strong>${fmtDate(dl)}</strong>${dl !== s.exercise_deadline ? html` <span class="small muted">(capped at expiration)</span>` : ''}`] as [string, unknown]] : []),
  ]))}

  ${section('exercise-periods', 'Post-termination exercise periods', html`
    ${kvTable(PTE_REASONS.map(([r, l]) => [l, html`${pte[r].months} ${pte[r].months === 1 ? 'Month' : 'Months'}${opts.admin && pte[r].source === 'grant' ? html` <span class="pill">this grant</span>` : ''}${h.termination_reason === r && h.termination_date ? html` <span class="pill warn">applies</span>` : ''}`]))}
    ${h.termination_date ? html`<p class="small">Terminated ${fmtDate(h.termination_date)}${h.termination_reason ? html` (${pteLabel(h.termination_reason).toLowerCase()})` : ''}.${s.exercise_deadline && dl ? html` Vested options can be exercised until <strong>${fmtDate(dl)}</strong>.` : ''}</p>` : ''}
    <p class="small muted">Refer to your Equity Incentive Plan and Option Agreement (under Documents below) for a more detailed explanation of post-termination exercise periods.</p>
    <h3>Term</h3>${kvTable([['Expiration of option grant', fmtDate(s.expiration_date)]])}`)}

  ${section('exercises', 'Exercises', exRows.length ? html`<div class="scroll"><table><thead><tr><th>Date</th><th>Reference</th><th class="num">Options</th><th class="num">Price</th><th class="num">Total</th><th class="num">FMV</th><th>Status</th><th>Certificate</th></tr></thead><tbody>
    ${exRows.map((e) => html`<tr><td>${fmtDate(e.date) || "Unknown"}</td><td>${e.ref ? html`<a href="/me/requests/${e.ref}">${e.ref}</a>` : html`<span class="muted">Imported</span>`}</td><td class="num">${fmtInt(e.qty)}</td><td class="num">${fmtUsd(e.price)}</td><td class="num">${fmtUsd(e.cost)}</td><td class="num">${fmtUsd(e.fmv)}</td><td>${exStatus[e.status] || e.status}</td><td>${e.certId ? html`<a href="/certificate/${e.certId}">${e.cert || 'View'}</a>` : ''}</td></tr>`)}
    </tbody></table></div>` : html`<p class="muted">This option grant has not been exercised.</p>`)}

  ${section('vesting', 'Vesting schedule', html`
    ${kvTable([
      ['Schedule name', vs.name],
      ['Vesting start', vs.start ? fmtDate(vs.start) : notRecorded],
      ['Fully vested', vs.fullyVested ? fmtDate(vs.fullyVested) : ''],
      ['Cliff', vs.cliff],
      ['Vesting', html`${vs.text}${vs.legal ? html`<div class="small muted" style="margin-top:6px">${vs.legal}</div>` : ''}`],
    ])}
    <h3>Progress</h3>
    <p>${fmtInt(b.vested)} of the ${fmtInt(b.granted)} options (${pct}%) in ${s.label} have vested.${h.termination_date && rows.some((r) => r.status === 'Forfeited') ? html` Vesting stopped at termination on ${fmtDate(h.termination_date)}.` : ''}</p>
    <div class="bar" style="margin:4px 0 6px"><i style="width:${Math.min(100, pct)}%"></i></div>
    ${vs.start ? html`<div class="row small muted" style="justify-content:space-between;margin-bottom:10px"><span>Vesting start: ${fmtDate(vs.start)}</span><span>Fully vested: ${fmtDate(vs.fullyVested)}</span></div>` : ''}
    ${overrideNote}
    ${rows.length ? html`<div class="scroll"><table class="vest-table"><thead><tr><th>Period</th><th>Vesting date</th><th class="num">Options vested</th><th class="num">Cumulative vested</th><th class="num">Exercised quantity</th><th>Status</th></tr></thead><tbody>
      ${rows.map((r) => html`<tr><td>${r.period}</td><td>${fmtDate(r.date)}</td><td class="num">${fmtInt(r.vested)}</td><td class="num">${fmtInt(r.cumulative)}</td><td class="num">${fmtInt(r.exercised)}</td><td>${r.status === 'Vested' ? html`<span class="pill good">Vested</span>` : r.status === 'Forfeited' ? html`<span class="pill bad">Forfeited</span>` : html`<span class="pill">Unvested</span>`}</td></tr>`)}
    </tbody></table></div>` : html`<p class="muted small">${s.vest_override_vested != null ? `No monthly schedule on file. ${fmtInt(b.vested)} vested (imported from Carta).` : 'No vesting schedule: fully vested at grant.'}</p>`}`)}

  ${section('approvals', 'Approvals', kvTable([
    ['Board approval date', s.board_approval_date ? fmtDate(s.board_approval_date) : notRecorded],
    ['Signed for the company by', s.approved_by || notRecorded],
    ['Accepted by holder', s.accepted_at ? html`${h.name}, ${fmtDate(s.accepted_at)}` : notRecorded],
    ...(plan?.board_approval_date ? [['Plan board approval', `${plan.name}, ${fmtDate(plan.board_approval_date)}`] as [string, unknown]] : []),
  ]))}

  ${section('documents', 'Documents and notes', html`
    ${planDocsList(d.pdocs)}
    <h3>Grant documents</h3>
    ${d.grantDocs.length ? html`<table><tbody>${d.grantDocs.map((x) => html`<tr><td style="width:40%">${x.kind || 'Document'}${x.admin_only ? ' · Admins only' : ''}</td><td><a href="/doc/${x.id}">${x.filename}</a></td></tr>`)}</tbody></table>` : html`<p class="muted small">No documents for this grant yet.</p>`}
    <h3>Notes</h3><p class="${s.notes ? '' : 'muted small'}" style="white-space:pre-wrap">${s.notes || 'No notes.'}</p>`)}`;
}

/** Page header with Print button. */
export function grantHeader(d: GrantData, back: { href: string; label: string }, extra: unknown = '') {
  return html`<style>
    .grant-sec{break-inside:auto}.grant-sec h2{border-bottom:1px solid var(--line);padding-bottom:6px}.grant-sec h3{font-size:15px;margin:18px 0 8px}
    table.kvt th{width:40%;color:var(--quiet);font-weight:500;font-size:14px;white-space:normal}
    @media print{main{max-width:none;padding:0}.grant-sec{break-inside:avoid-page}.vest-table tr,.kvt tr{break-inside:avoid}table{border-radius:0}a{color:inherit}.pill{border:0;padding:0}.bar{display:none}}
  </style>
  <div class="row noprint" style="justify-content:space-between"><a href="${back.href}">← ${back.label}</a><div class="row">${extra}<button class="btn sm" onclick="window.print()">Print</button></div></div>
  <div class="small muted" style="margin-top:12px">Option grant</div>
  <h1 style="margin-top:0">${d.s.label} · ${d.s.option_type || ''} grant to ${d.h.name}</h1>`;
}
