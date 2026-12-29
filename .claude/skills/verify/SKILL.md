---
name: verify
description: Check a SumoShares change end to end before saying it is done or opening a PR. Use after any change to the app, the import scripts, the schema or the reports.
---

# Verify a SumoShares change

This is a cap table. A wrong number here is worse than a missing feature. Run every step that applies, report what you ran and what you could not run, and never say a step passed if it did not run.

The owner approves and merges every PR and runs every deploy. Never run `npm run deploy`.

## 1. Typecheck and tests (every change)

```sh
node --version      # must be 24 or newer; on Node 22 the Form 3921 test fails to load
npm install
npm run typecheck
npm test
```

Baseline on Dec 29, 2026: 11 tests. On Node 22 one file (`form3921.test.mjs`) fails to load because `Uint8Array.fromBase64` is missing; that is the runtime, not the code. On an older Node, say "Form 3921 tests not run" in the report.

## 2. Look at it (any change a person can see)

```sh
npm run dev
```

Load the demo data (`seed-demo.sql`), then check the screen you changed as an admin and as a holder ("view as holder"). For an exercise change, walk one exercise from request to issued certificate.

## 3. Numbers (any change to import, securities, exercises, vesting, termination or reports)

1. Before the change, save the cap table, holders and options reports from the demo data.
2. After the change, export them again and diff. Every changed number needs a sentence in the PR saying why it changed.
3. If `tieout.targets.json` exists on this machine, run `npm run tieout` before and after. Report pass or fail only. Never paste real totals, names or counts into a PR, a commit or a test: this repo is public.

## 4. Records

| Must stay true | How to check |
|---|---|
| The audit log cannot be edited or deleted | the schema triggers still exist; try an UPDATE on a local copy |
| Every change to a security writes an audit row | do the action locally and read the log |
| No fabricated dates or certificate matches on import | `tests/import.test.mjs` passes |
| Exercises pause when the 409A has lapsed | set an expired valuation locally and try to exercise |
| Admin pages are admin only, and a holder sees only their own equity | log in as a demo holder and request another holder's page |

## 5. Tax and compliance outputs

Form 3921, ISO and NSO classification and 409A handling: tests passing does not make them right. Write "needs a person to check" in the PR and name what to check.

## 6. Migrations

Apply to a local database that already has demo data. Say whether it can be rolled back and whether a backup should be taken first.

## 7. Report

End the PR body with:

| Check | Result |
|---|---|
| Typecheck and tests | passed with counts and Node version, or the failures |
| Looked at it | screens checked, as admin and as holder |
| Numbers | reports diffed and what changed, tie-out pass or fail, or not applicable |
| Records | lines checked, or not applicable |
| Needs a person | what, or nothing |
