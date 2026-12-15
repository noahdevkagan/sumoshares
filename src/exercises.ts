import { all } from './db';
import { dateOk } from './app';
import { today } from './logic';
import { exerciseTax, missingAddress } from './exercise-tax';

type ExerciseFacts = {
  grant_type: string;
  grant_notes: string | null;
  termination_date: string | null;
  termination_reason: string | null;
  relationship: string | null;
  resulting_security_id: number | null;
  transfer_date: string | null;
  note: string | null;
  id: number;
  security_id: number;
  grant_label: string;
  grant_date: string;
  stakeholder_id: number;
  name: string;
  email: string | null;
  address: string | null;
  option_type: string;
  effective_date: string;
  price: number | null;
  fmv: number | null;
  quantity: number;
  certificate: string | null;
  review_id: number | null;
  type_uncertain: number;
  has_agreement: number;
};

export type Exercise = ExerciseFacts & { tax: ReturnType<typeof exerciseTax>; account: string; year: string };

export async function exercises(db: D1Database, filter?: number | 'recent'): Promise<Exercise[]> {
  const rows = await all<ExerciseFacts>(
    db,
    `SELECT t.id,t.security_id,t.effective_date,t.price,t.fmv,t.quantity,t.review_id,t.resulting_security_id,t.note,
    st.termination_date,st.termination_reason,st.relationship,s.notes grant_notes,s.option_type grant_type,r.issue_date transfer_date,
    s.label grant_label,s.issue_date grant_date,s.stakeholder_id,st.name,st.email,st.address,
    coalesce(t.reviewed_type,s.option_type) option_type, r.label certificate,
    (t.review_id IS NULL AND s.notes LIKE '%ISO disqualified%') type_uncertain,
    (EXISTS(SELECT 1 FROM exercise_requests e WHERE e.security_id=s.id AND e.reference=t.note AND e.agreement_text IS NOT NULL)
      OR EXISTS(SELECT 1 FROM documents d WHERE d.owner_type='transaction' AND d.owner_id=t.id AND d.kind='Exercise agreement')) has_agreement
    FROM ledger t JOIN securities s ON s.id=t.security_id JOIN stakeholders st ON st.id=s.stakeholder_id
    LEFT JOIN securities r ON r.id=t.resulting_security_id WHERE t.type='exercise'
    ${typeof filter === 'number' ? 'AND t.id=?' : ''}
    ${filter === 'recent' ? 'ORDER BY t.effective_date DESC, t.id DESC LIMIT 200' : 'ORDER BY t.effective_date, t.id'}`,
    ...(typeof filter === 'number' ? [filter] : []),
  );
  return rows.map(r => {
    const tax = exerciseTax(r.option_type, r, r.effective_date);
    let reason = '';
    if (!dateOk(r.effective_date)) reason = 'Missing exercise date';
    else if (r.type_uncertain) reason = 'Compare exercise and ISO disqualification dates in Carta';
    else if (!r.review_id && !r.termination_reason && r.termination_date && r.effective_date > r.termination_date &&
      r.option_type === 'ISO' && /Terminated \([^)]*(death|disability)/i.test(r.grant_notes || ''))
      reason = 'Check the termination reason recorded in Carta';
    else if (!r.review_id && r.note?.startsWith('Imported from Carta') && r.transfer_date && r.transfer_date !== r.effective_date)
      reason = 'Verify certificate match and transfer date in Carta';
    if (reason) {
      tax.type = 'Review';
      tax.reason = reason;
    } else if (r.review_id && tax.type === 'Review' && r.option_type === 'ISO') {
      tax.type = 'ISO';
      tax.reason = '';
    }
    const transfer = r.transfer_date || r.effective_date;
    const year = dateOk(r.effective_date) && dateOk(transfer) ? transfer.slice(0, 4) : '';
    return { ...r, tax, year, account: `SS-${r.id}` };
  });
}

export function issues(x: Exercise): string[] {
  const errors = [];
  if (!dateOk(x.grant_date)) errors.push('Missing grant date');
  if (!dateOk(x.effective_date) || x.effective_date < x.grant_date || x.effective_date > today())
    errors.push('Verify exercise date');
  if (!(x.fmv != null && x.fmv > 0 && Number.isFinite(x.fmv))) errors.push('Missing FMV');
  if (x.price == null || x.price < 0 || !Number.isFinite(x.price)) errors.push('Missing price');
  if (x.price != null && x.fmv != null && x.fmv < x.price && !x.review_id) errors.push('Check FMV below strike');
  if (x.type_uncertain || !['ISO', 'NSO'].includes(x.option_type)) errors.push('Verify option type');
  if (!Number.isSafeInteger(x.quantity) || x.quantity < 1) errors.push('Verify shares');
  if (!x.review_id && x.tax.type === 'Review' && !errors.includes(x.tax.reason)) errors.push(x.tax.reason);
  if (x.transfer_date && (!dateOk(x.transfer_date) || x.transfer_date < x.effective_date)) errors.push('Check certificate date');
  return errors;
}

export const needsAddress = missingAddress;
export const mayBeISO = (x: Exercise) => x.tax.type !== 'NSO' && (x.option_type !== 'NSO' || !!x.type_uncertain);

// An unknown date cannot safely be excluded from any year.
export function filingRows(rows: Exercise[], year: string) {
  const relevant = rows.filter(
    (x) =>
      mayBeISO(x) &&
      (!dateOk(x.effective_date) ||
        x.effective_date < x.grant_date ||
        x.effective_date > today() ||
        !x.year || x.year === year),
  );
  const blocked = relevant.filter((x) => issues(x).length || !x.name.trim() || needsAddress(x.address));
  return { relevant, blocked };
}
