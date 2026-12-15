import { all } from './db';
import { missingAddress, normalizeEin } from './exercise-tax';
import { issues, type Exercise } from './exercises';

export type ExerciseRow = Exercise;

export async function transferor(db: D1Database) {
  const rows = await all<{ key: string; value: string }>(db,
    "SELECT key,value FROM settings WHERE key IN ('company_legal_name','company_address','company_ein')");
  const values = Object.fromEntries(rows.map(r => [r.key, r.value?.trim()]));
  return { company: values.company_legal_name, address: values.company_address, ein: normalizeEin(values.company_ein || '') };
}

export type Transferor = Awaited<ReturnType<typeof transferor>>;

export function formIssues(r: ExerciseRow) {
  const errors = issues(r);
  if (r.tax.type !== 'ISO') errors.push(r.tax.reason || 'Not an ISO exercise');
  if (!r.name.trim()) errors.push('Employee name');
  if (missingAddress(r.address)) errors.push('Mailing address');
  return errors;
}

export function companyIssues(t: Transferor) {
  return [!t.company && 'legal name', !t.ein && 'valid EIN', missingAddress(t.address) && 'mailing address'].filter(Boolean);
}

// These fields also identify the version recorded as filed, without logging tax IDs.
export const formValues = (t: Transferor, r: ExerciseRow) => [
  r.year, r.account, t.company, t.ein, t.address, r.name, r.address, r.grant_date, r.effective_date, r.price, r.fmv, r.quantity,
];
