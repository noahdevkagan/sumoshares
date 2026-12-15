ALTER TABLE documents ADD COLUMN admin_only INTEGER NOT NULL DEFAULT 0 CHECK(admin_only IN (0,1));
UPDATE documents SET admin_only=1 WHERE lower(trim(kind)) IN ('board consent','409a') OR owner_type='valuation';
ALTER TABLE exercise_requests ADD COLUMN agreement_text TEXT;

-- Corrections preserve the imported facts, including any undated aggregate.
CREATE TABLE exercise_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id INTEGER NOT NULL REFERENCES transactions(id),
  effective_date TEXT NOT NULL,
  price REAL NOT NULL CHECK(price>=0),
  fmv REAL NOT NULL CHECK(fmv>0),
  option_type TEXT NOT NULL CHECK(option_type IN ('ISO','NSO')),
  source TEXT NOT NULL,
  reviewer TEXT NOT NULL,
  reviewed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX reviews_by_transaction ON exercise_reviews(transaction_id,id);
CREATE TRIGGER reviews_no_update BEFORE UPDATE ON exercise_reviews BEGIN SELECT RAISE(ABORT, 'reviews are append-only'); END;
CREATE TRIGGER reviews_no_delete BEFORE DELETE ON exercise_reviews BEGIN SELECT RAISE(ABORT, 'reviews are append-only'); END;

-- Older imports substituted the grant date. Empty dates count in current balances
-- but have no reporting year. Always read the latest verified facts.
CREATE VIEW ledger AS
SELECT t.id,t.security_id,t.type,t.quantity,
       coalesce(r.price,t.price) price,coalesce(r.fmv,t.fmv) fmv,
       coalesce(r.effective_date,CASE WHEN t.type='exercise' AND t.actor='carta-import'
         AND t.note='Imported from Carta (exercise date not in report)' THEN '' ELSE t.effective_date END) effective_date,
       t.resulting_security_id,t.note,t.actor,t.created_at,r.id review_id,r.option_type reviewed_type
FROM transactions t LEFT JOIN exercise_reviews r ON r.id=(
  SELECT max(id) FROM exercise_reviews WHERE transaction_id=t.id
);

-- A copy is recorded only after the backup bucket acknowledges the write.
CREATE TABLE document_backups (
  document_id INTEGER PRIMARY KEY REFERENCES documents(id),
  object_key TEXT NOT NULL,
  copied_at TEXT NOT NULL DEFAULT (datetime('now'))
);
