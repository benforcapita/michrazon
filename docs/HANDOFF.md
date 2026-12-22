# Where we left off (2026-12-22)

**The new version is built and tested, and is waiting in
[PR #10](https://github.com/benforcapita/michrazon/pull/10)
(`feat/personal-tender-lists`). It is not merged and not deployed. Migration
`0006` has not been applied to production.**

Merging to `main` deploys the website and the daily email worker together, so
do not merge before the gates below are closed.

## What the branch does

- Matches tenders to each subscriber's own profession, not only software,
  digital and AI (decisions: [HLD §19](design/HLD.md)).
- New signup, preferences and result pages.
- Understands a profile first, then matches. Both steps are local and free.
  Chat versions exist, are off by default, and were only tested with fake
  replies.
- Subscribers with a profile or saved keywords get their own list; everyone
  else gets a general list of every field. Nobody is sent a tender twice, and
  no email goes out when there is nothing new.
- Rolling back to the previous release is safe ([RUNBOOK](RUNBOOK.md),
  "Rolling back").

## Gates before merging

1. **Database.** Production is reported to have the original `0005`. Apply only
   `0006`, never `0005` again, with the files in [ops/0006](ops/0006):
   1. Run `1-preflight.sql` (read-only). Every row must say `ok = true`.
   2. Check that the username in `DB_URL_WEB` and `DB_URL_WORKER` is the owner
      shown in row 6.
   3. With Ben's approval, run `2-apply.sql` as one block, without adding
      `BEGIN`/`COMMIT`. It is all-or-nothing and records the migration.
   4. Run `3-postcheck.sql` (read-only). Every row must say `ok = true`.

   Avoid 07:00-09:00 Israel time and the minutes around :00 and :30. On any
   error nothing has changed: stop and look, do not repair by hand.
   `4-undo.sql` is only for before the new version is deployed.
2. **TypeSafe.** Confirm that up to 50 classifications a day are free on the
   current plan. Open tenders are classified again after the deploy.
3. **Resend.** In the account that owns the sending domain, confirm that the
   domain is verified and that open and click tracking are off.
4. **Settings.** Confirm that every variable the RUNBOOK lists for `web` and
   `worker` is set, webhook secret included. Leave `UNDERSTANDING_PROVIDER` and
   `MATCHER_PROVIDER` unset, and `APIFY_TENDERS_MAX_RESULTS` unset or at most 40.

**Next step: run `1-preflight.sql` and review its 8 rows.**

## Deploying, once approved

1. Merge PR #10 on a Thursday after 09:00 Israel time. No daily email goes out
   until Sunday, which leaves time to check.
2. Check the home page, a signup with your own address, preferences and
   unsubscribe.
3. On Sunday, check the 07:00 digest build before the 07:30 send.

## Still open

- Match quality has not been measured on real tenders and subscribers.
- Coverage is central government tenders and Be'er Sheva only, and depends on
  which sources are enabled.
- The privacy law review (HLD Q15) matters more now that the site collects
  business descriptions.
- `pnpm audit` reports known advisories in `postcss` (through Next.js) and in
  `zod` 3; both are already on `main`. Fixing `zod` needs version 4.
- `LLM_BASE_URL` is not supported on this branch (PRO-805 was never merged).
  Chat needs an OpenAI key and an OpenAI model name.

## Working locally

- `pnpm dev:local` serves the site at http://localhost:3210 with a throwaway
  database. Mail is printed, never sent.
- CI runs lint, typecheck, builds, tests, `pnpm dryrun:local` and the guards.
- If commands hang under `~/Desktop`, iCloud has offloaded `node_modules`. Work
  from a clone outside iCloud.
