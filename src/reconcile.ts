import { type C, actor, ip, str } from './app';
import { audit, loadLedger, one } from './db';
import { buildCapTable, fmtInt } from './logic';
import { html } from './views';

async function totals(db: D1Database) {
  const { holders, classes, plans, secs, txs } = await loadLedger(db);
  const cap = buildCapTable(holders, classes, plans, secs, txs);
  return [
    ['fullyDiluted', 'Fully diluted', cap.fullyDiluted],
    [
      'common',
      'Common outstanding',
      cap.classes.filter((c) => !c.cls.is_preferred).reduce((n, c) => n + c.outstanding, 0),
    ],
    [
      'preferred',
      'Preferred outstanding',
      cap.classes.filter((c) => c.cls.is_preferred).reduce((n, c) => n + c.outstanding, 0),
    ],
    ['optionsOutstanding', 'Options outstanding', cap.plans.reduce((n, p) => n + p.outstanding, 0)],
    ['available', 'Available in plans', cap.plans.reduce((n, p) => n + p.available, 0)],
    ['certificates', 'Certificates', secs.filter((s) => s.kind === 'share').length],
    ['grants', 'Grants', secs.filter((s) => s.kind === 'option').length],
    ['exercises', 'Exercises', txs.filter((t) => t.type === 'exercise').length],
  ] as const;
}

export async function compareTotals(c: C) {
  const f = await c.req.parseBody();
  const saved: Record<string, number> = {};
  for (const [key] of await totals(c.env.DB)) {
    const value = str(f[key]).replace(/,/g, '');
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))
      return c.text('Enter all eight Carta totals as whole numbers.', 400);
    saved[key] = Number(value);
  }
  await audit(c.env.DB, actor(c), 'carta_totals', 'company', null, null, saved, ip(c));
  return c.redirect('/admin/readiness?compared=1#compare');
}

export async function comparison(c: C) {
  const latest = await one(
    c.env.DB,
    "SELECT actor,at,after_json FROM audit_log WHERE action='carta_totals' ORDER BY id DESC LIMIT 1",
  );
  const targets = latest && JSON.parse(latest.after_json);
  const rows = await totals(c.env.DB);
  const mismatch = rows.filter(([key, , v]) => targets && targets[key] !== v);
  return html`<details class="card" id="compare" ${c.req.query('compared') || mismatch.length ? 'open' : ''}>
    <summary><strong>Compare Carta totals</strong> · ${!latest ? 'Awaiting Carta numbers' : mismatch.length ? `${mismatch.length} differences` : 'All eight totals match'}</summary>
    <p>Enter numbers from a Carta export as of today. Also check each holder and grant with the comparison script.</p>
    ${latest ? html`<p class="muted small">Last entered by ${latest.actor} · ${latest.at} UTC. Update the comparison after either ledger changes.</p>` : ''}
    <form method="post" action="/admin/readiness/compare"><div class="scroll"><table>
    <thead><tr><th>Measure</th><th>SumoShares today</th><th>Carta</th><th>Difference</th></tr></thead>
    <tbody>${rows.map(
      ([key, label, value]) => html`<tr><th scope="row">${label}</th><td>${fmtInt(value)}</td>
      <td><input name="${key}" aria-label="Carta ${label}" inputmode="numeric" value="${targets?.[key] ?? ''}" size="12" required></td>
      <td>${targets ? fmtInt(value - targets[key]) : '—'}</td></tr>`,
    )}</tbody></table></div>
    <button class="btn">Save and compare</button></form></details>`;
}
