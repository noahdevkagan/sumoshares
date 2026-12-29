# SumoShares agent guide

A small, self-hosted cap table and option-exercise app on Cloudflare Workers, D1 and R2. It is a system of record for who owns what. Read `README.md` for the full feature list and setup.

## Principles

1. Simple is better. Basic functions done right: issue, cancel, transfer, exercise, export. No feature that a small company does not need.
2. Wire is the default way to pay for an exercise. Paying online is optional.
3. Records must be clean enough to hand to a lawyer, an auditor or a buyer. Never fabricate a date, a certificate match or a number. Unknown stays unknown and is flagged.
4. The audit log is append-only. The database blocks edits and deletes on it. Do not work around that.
5. Totals must tie out to the source export. A change that breaks tie-out is a bug.

## Commands

```sh
npm install
npm run typecheck
npm test            # needs Node 24 or newer (Uint8Array.fromBase64)
npm run dev         # wrangler dev, local D1
npm run tieout      # compare totals against tieout.targets.json (not in git)
```

`npm run deploy` goes to production. Never run it. The owner deploys.

## Rules

- This repo is public. No real holder names, emails, share counts, exports or wire details in code, tests, fixtures, docs or PRs. Use made-up data (`seed-demo.sql`). `carta-exports/`, `*.xlsx`, `seed-carta.sql` and `tieout.targets.json` are ignored by git and stay that way.
- Secrets live in Wrangler secret bindings and `.dev.vars`, never in the repo.
- Tax and compliance outputs (Form 3921, ISO and NSO classification, 409A handling) are checked by a person before anyone relies on them. Say so in the PR when a change touches them.
- Before calling any change done, run the `verify` skill (`.claude/skills/verify/SKILL.md`).
