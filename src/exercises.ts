import { all } from './db';
import { dateOk } from './app';
import { today } from './logic';

export type Exercise = {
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

export function exercises(db: D1Database) {
  return all<Exercise>(
    db,
    `SELECT t.id,t.security_id,t.effective_date,t.price,t.fmv,t.quantity,t.review_id,
    s.label grant_label,s.issue_date grant_date,s.stakeholder_id,st.name,st.email,st.address,
    coalesce(t.reviewed_type,s.option_type) option_type, r.label certificate,
    (t.review_id IS NULL AND s.notes LIKE '%ISO disqualified%') type_uncertain,
    (EXISTS(SELECT 1 FROM exercise_requests e WHERE e.security_id=s.id AND e.reference=t.note AND e.agreement_text IS NOT NULL)
      OR EXISTS(SELECT 1 FROM documents d WHERE d.owner_type='transaction' AND d.owner_id=t.id AND d.kind='Exercise agreement')) has_agreement
    FROM ledger t JOIN securities s ON s.id=t.security_id JOIN stakeholders st ON st.id=s.stakeholder_id
    LEFT JOIN securities r ON r.id=t.resulting_security_id WHERE t.type='exercise' ORDER BY t.effective_date,t.id`,
  );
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
  return errors;
}

// Carta can supply just a two-letter state in an otherwise empty address.
// Catch obviously incomplete entries without assuming a US street or ZIP format.
export function needsAddress(address: string | null) {
  return !address?.trim() || /^[a-z]{2,3}$/i.test(address.trim());
}

export const mayBeISO = (x: Exercise) => x.option_type !== 'NSO' || !!x.type_uncertain;

// An unknown date cannot safely be excluded from any year.
export function filingRows(rows: Exercise[], year: string) {
  const relevant = rows.filter(
    (x) =>
      mayBeISO(x) &&
      (!dateOk(x.effective_date) ||
        x.effective_date < x.grant_date ||
        x.effective_date > today() ||
        x.effective_date.startsWith(year)),
  );
  const blocked = relevant.filter((x) => issues(x).length || !x.name.trim() || needsAddress(x.address));
  return { relevant, blocked };
}
