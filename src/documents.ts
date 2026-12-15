import { actor, ip, type C } from './app';
import { all } from './db';
import { html } from './views';

type Upload = { file: File; kind: string; owner: string; id: number | string | null; private: boolean };

export async function pdf(file: unknown): Promise<boolean> {
  return file instanceof File && file.size <= 25 * 1024 * 1024 && (await file.slice(0, 5).text()) === '%PDF-';
}

// Write under unique keys before publishing links. Commit all document links, the
// associated grant (if any) and audit records in one D1 transaction.
export async function saveDocuments(c: C, files: Upload[], statements: D1PreparedStatement[] = []) {
  const db = c.env.DB;
  for (const { file, kind, owner, id, private: restricted } of files) {
    const key = `${owner}/${crypto.randomUUID()}`;
    const adminOnly =
      restricted ||
      ['board consent', '409a'].includes(kind.trim().toLowerCase()) ||
      ['valuation', 'transaction'].includes(owner);
    await c.env.DOCS.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
    const ownerExpr = typeof id === 'string' ? '(SELECT id FROM securities WHERE label=?)' : '?';
    statements.push(
      db
        .prepare(
          `INSERT INTO documents(owner_type,owner_id,kind,filename,r2_key,content_type,uploaded_by,admin_only)
      VALUES (?,${ownerExpr},?,?,?,?,?,?)`,
        )
        .bind(owner, id, kind, file.name, key, file.type, actor(c), Number(adminOnly)),
    );
    if (owner === 'valuation') {
      statements.push(
        db
          .prepare(
            'UPDATE valuations SET document_id=(SELECT id FROM documents WHERE r2_key=?) WHERE id=? AND document_id IS NULL',
          )
          .bind(key, id),
      );
    }
    statements.push(
      db
        .prepare(
          `INSERT INTO audit_log(actor,action,entity,entity_id,after_json,ip)
      SELECT ?, 'upload','document',id,?,? FROM documents WHERE r2_key=?`,
        )
        .bind(actor(c), JSON.stringify({ owner, id, kind, adminOnly, name: file.name }), ip(c), key),
    );
  }
  return db.batch(statements);
}

export const bulkForm = html`<details class="card" id="upload">
  <summary><strong>Import signed PDFs and 409A reports</strong></summary>
  <p>Use the security label, exercise transaction ID or valuation date followed by two underscores and the document type.</p>
  <pre class="wire">ES-1__grant.pdf
ES-1__board.pdf
CS-1__certificate.pdf
123__exercise.pdf
2025-01-01__409a.pdf</pre>
  <p class="small">Record the valuation first. These copies are private to admins. Use a security’s upload form to share a separate copy with its holder.</p>
  <form method="post" action="/admin/readiness/import" enctype="multipart/form-data" class="row">
  <label>Up to 12 PDFs, 25 MB total<input type="file" name="files" multiple accept=".pdf" required></label>
  <button class="btn">Import documents</button></form></details>`;

export async function importDocuments(c: C) {
  const body = await c.req.parseBody({ all: true });
  const files = Array.isArray(body.files) ? body.files : [body.files];
  if (!files.length || files.length > 12) return c.text('Choose 1–12 PDFs.', 400);
  const db = c.env.DB;
  const [securities, valuations, txs, docs] = await Promise.all([
    all(db, 'SELECT id,label,kind FROM securities'),
    all(db, 'SELECT id,effective_date,document_id FROM valuations'),
    all(db, "SELECT id FROM transactions WHERE type='exercise'"),
    all(db, 'SELECT owner_type,owner_id,kind,filename FROM documents'),
  ]);
  const seen = new Set<string>();
  const pending: Upload[] = [];
  let size = 0;
  for (const file of files) {
    if (!(file instanceof File) || !(await pdf(file)) || (size += file.size) > 25 * 1024 * 1024)
      return c.text('Choose valid PDFs up to 25 MB total. No files imported.', 400);
    const match = /^(.+)__(grant|board|certificate|exercise|409a)\.pdf$/i.exec(file.name);
    if (!match) return c.text(`Check filename ${file.name}. No files imported.`, 400);
    const [, ref, token] = match;
    const type = token.toLowerCase();
    const kind = (
      {
        grant: 'Grant agreement',
        board: 'Board consent',
        certificate: 'Certificate',
        exercise: 'Exercise agreement',
        '409a': '409A',
      } as Record<string, string>
    )[type];
    const owner = type === '409a' ? 'valuation' : type === 'exercise' ? 'transaction' : 'security';
    const matches =
      owner === 'valuation'
        ? valuations.filter((v) => v.effective_date === ref)
        : owner === 'transaction'
          ? txs.filter((t) => String(t.id) === ref)
          : securities.filter((s) => s.label === ref && s.kind === (type === 'certificate' ? 'share' : 'option'));
    const id = matches[0]?.id;
    const key = `${owner}:${id}:${kind}`;
    if (
      matches.length !== 1 ||
      matches[0].document_id ||
      seen.has(key) ||
      docs.some((d) => d.owner_type === owner && d.owner_id === id && d.kind === kind && d.filename === file.name)
    )
      return c.text(`Missing, ambiguous or duplicate record for ${file.name}. No files imported.`, 409);
    seen.add(key);
    pending.push({ file, kind, owner, id, private: true });
  }
  await saveDocuments(c, pending);
  return c.redirect(`/admin/readiness?imported=${pending.length}`);
}
