import { dateOk } from './app';
import { all } from './db';
import { addMonths, today, type Stakeholder } from './logic';

type Employment = Pick<Stakeholder, 'termination_date' | 'termination_reason' | 'relationship'>;
type Treatment = { type: 'ISO' | 'NSO' | 'Review'; reason: string };

// Tax status at exercise is independent of the contractual window for exercising.
export function exerciseTax(grantType: string | null, holder: Employment, date: string): Treatment {
  if (grantType === 'NSO') return { type: 'NSO', reason: '' };
  if (grantType !== 'ISO') return { type: 'Review', reason: 'Confirm grant type' };
  if (!dateOk(date)) return { type: 'Review', reason: 'Verify exercise date' };
  const end = holder.termination_date;
  if (!end && /^(ex-|advisor|consultant)/i.test(holder.relationship || ''))
    return { type: 'Review', reason: 'Verify employment end date' };
  if (end && !dateOk(end)) return { type: 'Review', reason: 'Invalid employment end date' };
  if (!end || date <= end) return { type: 'ISO', reason: '' };
  if (holder.termination_reason === 'death')
    return { type: 'Review', reason: 'Verify estate or beneficiary and tax treatment' };
  const disability = holder.termination_reason === 'disability';
  const cutoff = addMonths(end, disability ? 12 : 3);
  if (date > cutoff) return { type: 'NSO', reason: `ISO window ended ${cutoff}` };
  return { type: 'ISO', reason: disability ? 'Confirm qualifying disability under section 22(e)(3)' : '' };
}

export const addressMessage = 'A mailing address is required for ISO exercises.';

// A Carta address can be just a country or a placeholder.
export function missingAddress(address: string | null | undefined) {
  return !address?.trim() || /^(?:[-,\s]+|[a-z]{2,3}|n\/?a|unknown|u\.?s\.?a?\.?|united states(?: of america)?)$/i.test(address.trim());
}

export function missingIsoAddress(grantType: string | null, tax: Treatment, address: string | null) {
  return grantType === 'ISO' && tax.type !== 'NSO' && missingAddress(address);
}

// Keep existing, imported and pending ISO exercises covered when either profile is edited.
export async function needsAddress(db: D1Database, holderId: number) {
  const rows = await all<Employment & { effective_date: string | null; reviewed_type: string | null }>(db, `
    SELECT st.termination_date, st.termination_reason, st.relationship, e.effective_date, e.reviewed_type
    FROM securities s JOIN stakeholders st ON st.id=s.stakeholder_id JOIN (
      SELECT security_id, effective_date, reviewed_type FROM ledger WHERE type='exercise'
      UNION ALL SELECT security_id, NULL, NULL FROM exercise_requests WHERE status IN ('requested','paid')
    ) e ON e.security_id=s.id WHERE s.stakeholder_id=? AND coalesce(e.reviewed_type,s.option_type)='ISO'`, holderId);
  return rows.some(r => r.reviewed_type === 'ISO' || exerciseTax('ISO', r, r.effective_date ?? today()).type !== 'NSO');
}

export function normalizeEin(value: string) {
  return /^\d{2}-?\d{7}$/.test(value) ? value.replace(/^(\d{2})-?/, '$1-') : '';
}
