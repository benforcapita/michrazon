# Where we left off (2026-12-22, 15:20 Israel time)

**The new version is live.** [PR #10](https://github.com/benforcapita/michrazon/pull/10)
was merged at 12:50 Israel time (`f5412a2` on `main`), and Railway deployed the
website and the daily email worker. The home page and the public pages respond.

**Not confirmed: whether migration `0006` was applied to production.** The live
code needs it. Without it, signups that include a profile, the preferences page
and the 07:00 digest build all fail, so no daily email goes out. The first
build with the new version is on Wednesday 2026-12-23 at 07:00.

## Next step, before Wednesday 07:00

Run [ops/0006/3-postcheck.sql](ops/0006/3-postcheck.sql) on production. It is
read-only.

- **Rows 1-7 say `ok = true`:** `0006` is in place. Continue with the checks
  below. Row 8 ("tables are empty") may be `false` once someone has signed up
  with a profile; that is fine.
- **It says `subscriber_understandings` does not exist:** `0006` is missing.
  1. Run `1-preflight.sql` (read-only). Every row must say `ok = true`, and the
     username in `DB_URL_WEB` and `DB_URL_WORKER` must be the owner in row 6.
  2. With Ben's approval, run `2-apply.sql` as one block, without adding
     `BEGIN`/`COMMIT`. It is all-or-nothing and records the migration. Avoid
     the minutes around :00 and :30. Never run `0005` again.
  3. Run `3-postcheck.sql` again.
- **Anything else:** stop and look; do not repair by hand. Redeploying the
  previous release (`506b034`) is safe ([RUNBOOK](RUNBOOK.md), "Rolling back").

Do not run `4-undo.sql` while the new version is live.

## What the new version does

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

## Checks that were still open when it was merged

1. **TypeSafe.** Confirm that up to 50 classifications a day are free on the
   current plan. Open tenders are being classified again from 06:00 on Wednesday.
2. **Resend.** In the account that owns the sending domain, confirm that the
   domain is verified and that open and click tracking are off.
3. **Settings.** Confirm that every variable the RUNBOOK lists for `web` and
   `worker` is set, webhook secret included. Leave `UNDERSTANDING_PROVIDER` and
   `MATCHER_PROVIDER` unset, and `APIFY_TENDERS_MAX_RESULTS` unset or at most 40.
4. **The site.** Once `0006` is confirmed: a signup with your own address and a
   profession, preferences, unsubscribe.
5. **Wednesday morning.** Check the 07:00 digest build before the 07:30 send.

## Still open

- Match quality has not been measured on real tenders and subscribers.
- Coverage is central government tenders and Be'er Sheva only, and depends on
  which sources are enabled.
- The privacy law review (HLD Q15) matters more now that the site collects
  business descriptions.
- `pnpm audit` reports known advisories in `postcss` (through Next.js) and in
  `zod` 3; both are already on `main`. Fixing `zod` needs version 4.
- `LLM_BASE_URL` is not supported (PRO-805 was never merged).
  Chat needs an OpenAI key and an OpenAI model name.

## Working locally

- This note and `ops/0006` are on `feat/personal-tender-lists`, added after the
  merge. Bringing them to `main` redeploys both services.
- `pnpm dev:local` serves the site at http://localhost:3210 with a throwaway
  database. Mail is printed, never sent.
- CI runs lint, typecheck, builds, tests, `pnpm dryrun:local` and the guards.
- If commands hang under `~/Desktop`, iCloud has offloaded `node_modules`. Work
  from a clone outside iCloud.
