# SumoShares

A small, self-hosted cap table and option-exercise app. It replaces Carta for companies that mostly just need to:

- keep the cap table (who owns what) as the system of record
- let shareholders and option holders log in and see their equity
- let option holders exercise (wire or optional online payment) and get their shares issued
- track 409A valuations and option deadlines, with email reminders
- export everything cleanly (CSV, Open Cap Table Format) for lawyers, auditors or a buyer

It runs entirely on Cloudflare: Workers (app), D1 (database), R2 (documents and nightly backups), Cron Triggers (reminders). Email (login links, reminders) goes through [SendFox](https://sendfox.com) transactional email. Expected cost: free on Cloudflare's free plan for a typical company.

We built it to move AppSumo off Carta (about $10k a year) after seeing we only used a fraction of it. More at [sumoshares.com](https://sumoshares.com).

| Admin: cap table | Admin: holders |
|---|---|
| ![Cap table](https://sumoshares.com/shot-captable.png) | ![Holders](https://sumoshares.com/shot-holders.png) |
| **Holder: their equity** | **Holder: exercise options** |
| ![Holder view](https://sumoshares.com/shot-holder.png) | ![Exercise](https://sumoshares.com/shot-exercise.png) |

*Screenshots use made-up demo data.*

## What's in it

**Holders** (log in with an emailed magic link, no passwords):
- Shares, options (granted, vested, exercised, available), exercise price, deadline countdown, current FMV, % ownership
- Exercise options: pick a quantity, accept the agreement by typing your name, get wire instructions with a reference code. Optional "Pay online" (Stripe ACH or card) if you add a Stripe key
- Request status, certificates, documents, update email and address

**Admins** (emails listed in `ADMIN_EMAILS`):
- Cap table by class with an as-of date picker, fully diluted totals, plan pool
- Holders table: sortable, searchable, filters (employees, ex-employees, investors, deadline in 90 days), CSV export, "view as holder"
- Securities: issue shares, record externally approved grants with a signed agreement, board consent and valid grant-date valuation, cancel, repurchase, transfer, forfeit, expire, upload documents
- Termination: stops vesting, forfeits unvested options, sets the post-termination exercise deadline
- Exercise queue: mark paid, approve (issues the next certificate and records FMV), cancel
- 409A: record valuations; a banner shows from 90 days before expiry; exercises pause automatically if it lapses
- Readiness compares Carta totals, flags exercise and document gaps, tracks backups and exports Form 3921 inputs by year.
- Reports: cap table, holders, securities, options, exercises with payroll classification, annual Form 3921 worksheets and fillable employee and corporation PDFs, transactions, audit log, OCF JSON, full backup
- Audit log of every change; the database blocks edits and deletes on it

**Daily job:** 409A reminders to admins at 90/60/30/7/0 days, option-deadline reminders to holders at 90/30/7 days, auto-expire options past their deadline, nightly JSON and incremental document backups to R2, Monday digest of open requests.

## Step 1: Export your data from Carta

Everything comes from Carta's standard reports. No Carta API access is needed.

1. Log in to Carta and open your company.
2. In the left sidebar go to **Essentials > Run reports**, then click **All Reports**.
3. Open each report below, keep the "As of" date as today, and click **Export to Excel**. Carta builds the file in the background; the **Downloads** button at the top of the page shows a count when they're ready. Open it and click **Download** on each one.

   | Report | Section in Carta | Used for |
   |---|---|---|
   | **Securities Ledger** (required) | Securities | Every certificate and option grant, with vesting, exercised, forfeited and expired counts |
   | **Stakeholder Details** (required) | Stakeholder | Names, emails, relationships, addresses |
   | **Exercised and Settled** (recommended) | Transactions | Exercise dates and FMV at exercise (for Form 3921) |
   | **OCX** (recommended) | Capitalization | Authorized shares per class and the plan reserve history |
   | **Options Outstanding Report** | Securities | Cross-check for vested and exercisable counts |
   | **Cap Table** | Capitalization | Cross-check per holder (fully diluted) |

   If Chrome only saves the first file, look for the "This site is trying to download multiple files" prompt near the address bar and click **Allow**.

4. Grab the documents too (Carta doesn't put them in reports):
   - **Share certificates:** Essentials > Manage equity > Shares, tick the select-all box, then **Actions > Print certificates and full detail**, and save as PDF.
   - **409A reports:** Compliance & Tax > Valuations > Download 409A report.
   - **Grant agreements and everything else:** ask Carta support for a bulk document export before you cancel.
5. Write down the totals on Carta's cap table page (fully diluted, each class outstanding, options outstanding, available in plan) and the counts of certificates, grants and completed exercises. You'll check against them in Step 3.
6. Put all the exported `.xlsx` files in one folder, e.g. `~/carta-exports`.

## Step 2: Deploy to Cloudflare (about 15 minutes)

```bash
git clone https://github.com/noahdevkagan/sumoshares && cd sumoshares
npm install
npx wrangler login

# Database and storage
npx wrangler d1 create sumoshares            # paste the database_id into wrangler.toml (both places)
npx wrangler r2 bucket create sumoshares-docs
npx wrangler r2 bucket create sumoshares-backups  # separate private backup bucket
npx wrangler d1 execute sumoshares --remote --file=schema.sql
```

Upgrading an existing install: run each new file in `migrations/` once, in order, before deploying (for example `npx wrangler d1 execute sumoshares --remote --env production --file=migrations/0001_grant_detail.sql`). Fresh installs don't need them, `schema.sql` already has every column.

The production `BACKUPS` binding in `wrangler.toml` uses that separate private bucket. Without it, copies stay in the original bucket and Readiness displays a warning.

Edit `wrangler.toml`: under `[env.production]` set the `routes` line to your domain, and under `[env.production.vars]` set `APP_URL`, `ADMIN_EMAILS` and `MAIL_FROM` (an address on your domain). Keep `routes` under `[env.production]` and not under `.vars`, or Cloudflare treats it as plain text.

Email: in SendFox, add your domain under **Settings > Domains** and add the 3 DNS records it shows, then create a transactional API key under **Transactional** and run `npx wrangler secret put SENDFOX_API_KEY --env production`. `MAIL_FROM` must be on that domain. Prefer Resend? Set `RESEND_API_KEY` as a secret instead.

```bash
openssl rand -hex 32 | npx wrangler secret put SESSION_SECRET --env production
npx wrangler deploy --env production
```

Optional online payments: `npx wrangler secret put STRIPE_SECRET_KEY --env production` and `STRIPE_WEBHOOK_SECRET` (webhook URL `https://<your-domain>/stripe/webhook`, events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`).

## Step 3: Import and tie out

```bash
# Optional: check every column was recognized
node scripts/import-carta.mjs ~/carta-exports --inspect

# Build the import (add your current 409A and legal name)
node scripts/import-carta.mjs ~/carta-exports --fmv 4.25 --fmv-date 2026-01-01 --company "Acme, Inc." > seed-carta.sql

# Load it
npx wrangler d1 execute sumoshares --remote --file=seed-carta.sql

# Check totals against the numbers you wrote down
cp tieout.targets.example.json tieout.targets.json   # fill in your Carta numbers
node scripts/tieout.mjs --remote                      # must say "All totals match Carta"

# Check every holder and every outstanding grant (reads the Cap Table and Options Outstanding exports)
node --experimental-strip-types scripts/compare-carta.mjs ~/carta-exports --remote
```

The importer prints warnings for anything it couldn't reproduce exactly (for example a custom vesting schedule). In those cases it uses Carta's vested number. `seed-carta.sql` and `tieout.targets.json` contain your real data and are gitignored. Keep them out of the repo.

Then log in at your domain with an admin email, open **Settings**, and fill in the legal name, EIN, company mailing address, wire instructions, exercise agreement text and controller email.

## Preparing Form 3921

1. In **Reports → Form 3921**, choose the transfer year. Follow the holder links to fix missing mailing addresses across all years. ISO requests and approvals require an address. Review addresses imported from Carta for completeness.
2. Check the worksheet against the ledger. It uses the linked certificate date for the year when available and the actual exercise date for box 2. Missing prices or FMVs stay blank and block PDF preparation. Undated imports, uncertain certificate matches and grants marked disqualified by Carta need manual review. The all-exercises CSV keeps both the grant type and the treatment at exercise.
3. Confirm eligibility using the [IRS instructions](https://www.irs.gov/instructions/i3921). The report assumes a single issuer transferring its own stock and uses the recorded employment end date. The ordinary [three-month window](https://www.law.cornell.edu/uscode/text/26/422) is independent of grant expiration. A disability termination uses one year, so verify it qualifies. Check estate exercises, rehires, changes in employment status and reporting exceptions separately.
4. File through [IRS IRIS](https://www.irs.gov/filing/e-file-information-returns-with-iris) or a provider using the full employee TIN from payroll. The worksheet is for review and data entry. SumoShares does not submit returns or send tax forms. Complete the employee TIN offline in the fillable PDFs and check the address lines before furnishing Copy B securely and keeping Copy C. Keep SSNs and completed forms out of SumoShares. The company EIN is in settings, admin worksheets, PDFs and backups.
5. Record completion in the report. The audit log keeps a fingerprint of the worksheet fields, so changes trigger a review. It cannot track edits made offline. For corrections, follow your filing provider’s process, regenerate corrected copies and record the correction.

The bundled [IRS form](https://www.irs.gov/pub/irs-pdf/f3921.pdf) is the April 2025 revision for 2025 and later years until superseded. Earlier years have worksheets only. Verify the revision and field mappings before replacing `src/f3921.pdf.bin`.

## Readiness and historical records

For existing installations with migration 0001 already applied, first back up the database and R2 files. Create the private `sumoshares-backups` bucket or point the production `BACKUPS` binding at your own separate private bucket. Apply `migrations/0002_readiness.sql` once before deploying the updated Worker. Fresh databases use `schema.sql` only.

```bash
npx wrangler d1 execute sumoshares --remote --env production --file=migrations/0002_readiness.sql
```

Open **Admin → Readiness**. Enter the eight Carta totals for the same day. These reference numbers are saved in the audit log. Also compare individual holders, grants, certificates and exercises. A totals match cannot detect offsetting errors.

- Open a flagged exercise and verify the quantity, date, option type, strike and exercise-date FMV against the underlying documents. A below-strike value may be confirmed with a source. The `ledger` view uses the latest append-only review and preserves original transactions. Changes to exercise facts do not rewrite signed requests or certificates. Reconcile any differences with the original paperwork.
- Unknown dates count in balances and have no reporting year. Historical balances remain provisional until dates are verified. If Carta supplied an aggregate for multiple events, obtain the dated events and reconcile the import before signing off. The review form is for one exercise only.
- The Readiness CSV covers ISO exercises by transfer year. Use Reports → Form 3921 for the working copy with missing values flagged. Unresolved ISO dates or uncertain classifications can block export. Have the preparer verify reportable transfers and reporting year, add company and employee tax IDs in the filing system, file and deliver statements. Keep tax IDs out of notes, reviews and uploads. The general exercises CSV includes unresolved rows.
- For new grants, collect board consent and signatures externally first. Upload the consent and signed agreement when recording the grant. Only the agreement is shared with the holder. Check older files filed under generic labels manually. The migration makes existing Board consent and 409A labels private. Earlier exercise requests with no saved terms need original evidence.
- Upload up to 12 historical PDFs at a time, 25 MB combined. Name them `ES-1__grant.pdf`, `ES-1__board.pdf`, `CS-1__certificate.pdf`, `123__exercise.pdf` (ledger transaction ID) or `2025-01-01__409a.pdf` (existing valuation effective date). Bulk files stay private. All filenames must resolve before import. Enter missing historical valuations under **409A** first. Compare the history against Carta even if every grant date has coverage.
- Use **Save diligence folder** in desktop Chrome over HTTPS or localhost. Choose a secure destination. A completed folder contains `ledger.json` and the documents it indexes. It includes private records and board materials. Review and redact before sharing. A partial folder after an error should be discarded.

### Backups and restore checks

The daily job writes `backups/YYYY-MM-DD.json` and copies up to ten pending documents per run. Use **Back up next files** to drain larger migrations. With a separate `BACKUPS` bucket, the JSON is written to both buckets and files are copied to `documents/<original R2 key>` in the backup bucket. Otherwise, copies live at `backups/documents/<original R2 key>` in `DOCS`. Keep these file copies outside any expiration policy for JSON snapshots.

The count tracks successful writes. It cannot detect later deletion. Test recovery into an isolated database and private bucket before canceling Carta. Restore the raw backup tables with original IDs and deferred foreign keys, restoring documents before valuations. Copy each file back to its original `documents.r2_key`, compare the restored counts and open a sample of files as both admin and holder. Backup progress is deliberately rebuilt after a restore. Remember to retain Worker secrets separately.

## Before you cancel Carta

1. Tie-out and the per-holder comparison both pass.
2. All documents are downloaded from Carta (certificates, grant agreements, 409A reports), and the ones holders need are uploaded here.
3. The next 409A is ordered and you know when the current one expires.
4. A few holders have tried it, and you have run both systems side by side for 30 days.
5. Counsel has reviewed the diligence folder and any unusual grants.
6. Your accountant has checked historical filings and the reporting handoff, and you have tested a restore.

## Local development

With Node 22.13+ and dependencies installed, run `npm run typecheck` and `npm test`. Tests use temporary workbooks, in-memory SQLite and local Miniflare bindings, with no external mail delivery.

```bash
echo "SESSION_SECRET=dev-secret-change-me" > .dev.vars
npx wrangler d1 execute sumoshares --local --file=schema.sql
npx wrangler d1 execute sumoshares --local --file=seed-demo.sql     # placeholder data
npx wrangler dev
# open http://localhost:8787 and log in as you@example.com; the login link shows on screen in dev
```

## Files

| File | What |
|---|---|
| `schema.sql` | Tables. Audit log and transactions are append-only (enforced by triggers) |
| `src/logic.ts` | Vesting, balances and cap table math (no I/O, easy to test) |
| `src/home.ts`, `public/` | Public landing page and its screenshots (edit or delete for your company) |
| `src/holder.ts` | Holder portal, exercise flow, certificates, documents |
| `src/admin.ts` | Admin screens and ledger actions |
| `src/reports.ts` | CSV, OCF and backup exports |
| `src/readiness.ts`, `src/exercises.ts`, `src/reconcile.ts` | Admin checks, historical reviews and comparisons |
| `src/documents.ts`, `src/backup.ts` | Private document import and backups |
| `src/cron.ts` | Daily reminders, expirations, backups |
| `src/auth.ts` | Magic links, signed session cookie, CSRF check, Stripe signature check |
| `src/mail.ts` | Email via Cloudflare Email Sending or Resend |
| `scripts/import-carta.mjs` | Carta exports to SQL |
| `scripts/tieout.mjs` | Totals vs Carta |
| `scripts/compare-carta.mjs` | Every holder and outstanding grant vs Carta |

## Not included (do these outside the app)

409A valuations (buy from a provider), IRS submission and employee delivery of Form 3921, payroll withholding on NSO exercises, board consents, Rule 701 tracking, SAFEs, warrants and RSUs.

## License

MIT
