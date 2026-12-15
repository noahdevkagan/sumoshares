import { all, run, dumpTables, type Env } from './db';
import { today } from './logic';

export const backupPrefix = (env: Env) => (env.BACKUPS ? 'documents/' : 'backups/documents/');

// Bounded per run so a large migration can drain over several invocations.
// Object keys are immutable. Switching to a separate bucket requeues local copies.
export async function backupDocuments(env: Env) {
  const bucket = env.BACKUPS ?? env.DOCS;
  const prefix = backupPrefix(env);
  const pending = await all(
    env.DB,
    `SELECT d.id,d.r2_key FROM documents d
    LEFT JOIN document_backups b ON b.document_id=d.id
    WHERE b.object_key IS NULL OR b.object_key != ? || d.r2_key ORDER BY d.id LIMIT 10`,
    prefix,
  );
  const missing = [];
  for (const doc of pending) {
    const source = await env.DOCS.get(doc.r2_key);
    if (!source) {
      missing.push(doc.id);
      continue;
    }
    const key = prefix + doc.r2_key;
    const stored = await bucket.put(key, source.body, { httpMetadata: source.httpMetadata });
    if (!stored || stored.size !== source.size) throw new Error(`Backup failed for document ${doc.id}`);
    await run(env.DB, 'INSERT OR REPLACE INTO document_backups(document_id,object_key) VALUES(?,?)', doc.id, key);
  }
  if (missing.length) throw new Error(`Missing source documents: ${missing.join(', ')}`);
  return pending.length;
}

export async function nightlyBackup(env: Env) {
  const dump = await dumpTables(env.DB);
  const body = JSON.stringify(dump);
  const key = `backups/${today()}.json`;
  const opts = { httpMetadata: { contentType: 'application/json' } };
  await env.DOCS.put(key, body, opts);
  if (env.BACKUPS) await env.BACKUPS.put(key, body, opts);
  return backupDocuments(env);
}
