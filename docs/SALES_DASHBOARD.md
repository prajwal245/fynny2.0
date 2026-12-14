# Sales dashboard (Admin, Sales)

Shows, for the sales team, **who brought in which firm** and whether the firm started using FynHelp. Figures come from the
database and are computed by code; a number that cannot be computed says why.

## What each number means
| Number | Definition |
|---|---|
| Signup | a `ca_firms` row is created (test and demo firms excluded) |
| Activated | the firm's first document upload (`ca_billing.trial_started_at`). The 14-day trial starts here |
| Trial active | activated and the trial has not ended |
| Paid | an active subscription |
| Demo booked | Calendly reports a booking (`sales_demo_events`), counted per rep from the day this shipped. Not tied to a firm |
| Target | per rep: 1-2 signups a day times the working days in the range (Mon to Fri). Team line: 5 a day |
| Goal | 100 signups and 30 activated firms by 31 Dec 2026, with the daily pace needed from today |
| Days with no upload | days since signup for firms not yet activated; 2+ is flagged so someone calls them |

Links sent and calls made are **not** measured by the product. GA4 counts only visitors who accepted cookies, so it will
show fewer than this dashboard.

## Credit rule
See `ATTRIBUTION_SETUP.md`: manager correction, then last tagged click within 30 days, then first click, then "helped by",
then Unknown handle / Unattributed. A manager can set the credited rep on a firm (reason required); the captured tags are
never overwritten and the change is audit-logged and shown as "(set by Name)".

## Roles and access
- `sales_rep`: sees only their own handle's firms. A firm row shows: name, signup date, owner email and phone, first and
  last click, trial status, activated (with date), clients count, demo booked, paid. Nothing else: no billing amounts,
  documents, client names, transactions, MIS, AI usage, audit logs or settings.
- `sales_manager`: all reps, edits reps and targets, corrects credit.
- Granted by `super_admin` / `admin` on Admin, Team. Enforced on the server (`src/lib/admin/sales.server.ts`) and tested
  (`tests/unit/sales-access.test.ts`); hiding the menu is not the control.

## Add a new SDR
1. A Super Admin or Admin opens Admin, Sales, Reps and uses **Invite and add rep**: work email, name and handle (their lower-case first
   name, the same as `utm_content`). One step: the person gets an email to set a password, is given the Sales rep role, and gets the handle.
2. Someone who already has a Sales role (given in Admin, Team) appears in the "Add a person with a sales role" list instead.
3. Give them their six links from `SOCIAL_TEAM_LINKS.md` (section signups-dec26).
A Sales manager can edit reps and targets but cannot invite: handing out admin access needs the right to manage the team.
(Before this change the Team screen refused the two Sales roles and the Reps form stayed hidden until someone held one, so a new firm could not add anyone.)

## Backfill (dry run)
Credit is computed when the dashboard is read, so nothing is written back. `SUPABASE_ACCESS_TOKEN=... node scripts/sales-backfill.mjs [--list]`
prints how many firms since 30 Oct 2026 each rep, Unknown handle and Unattributed would get, to check the rule against real data.

## Migrations
`20261211090000_sales_roles_enum.sql` then `20261211090100_sales_dashboard.sql`, run as two separate statements in order
(an enum value cannot be used in the same transaction that adds it).
