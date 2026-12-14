-- 0001: grant detail page, post-termination exercise periods, approvals, plan documents, DB-managed admins.
-- Additive only: new columns and one new table, plus a backfill of board_approval_date from notes. Run ONCE against an existing database:
--   npx wrangler d1 execute sumoshares --remote --env production --file=migrations/0001_grant_detail.sql
-- Fresh installs don't need it: schema.sql already includes these columns.

-- Post-termination exercise periods per plan (months). The constant DEFAULT fills existing plan rows.
ALTER TABLE plans ADD COLUMN pte_voluntary_months INTEGER DEFAULT 3;
ALTER TABLE plans ADD COLUMN pte_involuntary_months INTEGER DEFAULT 3;
ALTER TABLE plans ADD COLUMN pte_cause_months INTEGER DEFAULT 3;
ALTER TABLE plans ADD COLUMN pte_death_months INTEGER DEFAULT 12;
ALTER TABLE plans ADD COLUMN pte_disability_months INTEGER DEFAULT 12;
ALTER TABLE plans ADD COLUMN pte_retirement_months INTEGER DEFAULT 3;

-- Per-grant overrides (NULL = use the plan's value)
ALTER TABLE securities ADD COLUMN pte_voluntary_months INTEGER;
ALTER TABLE securities ADD COLUMN pte_involuntary_months INTEGER;
ALTER TABLE securities ADD COLUMN pte_cause_months INTEGER;
ALTER TABLE securities ADD COLUMN pte_death_months INTEGER;
ALTER TABLE securities ADD COLUMN pte_disability_months INTEGER;
ALTER TABLE securities ADD COLUMN pte_retirement_months INTEGER;

-- Approvals (NULL = not recorded)
ALTER TABLE securities ADD COLUMN board_approval_date TEXT;
ALTER TABLE securities ADD COLUMN approved_by TEXT;
ALTER TABLE securities ADD COLUMN accepted_at TEXT;

-- Why a holder left (picks the post-termination period)
ALTER TABLE stakeholders ADD COLUMN termination_reason TEXT;

-- Admins managed in the app (in addition to the ADMIN_EMAILS env var)
CREATE TABLE IF NOT EXISTS admins (
  email TEXT PRIMARY KEY,
  added_by TEXT,
  added_at TEXT DEFAULT (datetime('now'))
);

-- Backfill board approval dates the old "new grant" form appended to notes as "Board approved YYYY-MM-DD".
-- SQLite has no regex, so match the prefix and check the 10 characters after it look like a date. Notes are left as is.
UPDATE securities
SET board_approval_date = substr(notes, instr(notes, 'Board approved ') + 15, 10)
WHERE board_approval_date IS NULL
  AND instr(notes, 'Board approved ') > 0
  AND substr(notes, instr(notes, 'Board approved ') + 15, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]';
