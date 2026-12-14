# GA4: which campaign, person or ad each sign-up came from

## What is in the code
- The Google tag (`G-GEZMCK8JYS`) is in the `<head>` of every page (`src/routes/__root.tsx`), on `fynhelp.com` and
  `www.fynhelp.com` only, with Consent Mode: analytics storage is denied until the visitor accepts cookies.
- On a visitor's first landing, `utm_source / utm_medium / utm_campaign / utm_content / utm_term` (and `gclid`,
  `fbclid`) are saved in the browser (`src/lib/utm.ts`) and kept while they browse.
- These conversions now carry those tags as event parameters: `sign_up`, `generate_lead` (demo booked),
  `waitlist_signup`, `cta_click`, `tutorial_complete` (onboarding done), `subscription_upgraded`.
  Plain traffic with no campaign tags sends none, so it is not mislabelled.

### Added for the sales campaign (signups-dec26)
- New events: `trial_started` (the firm's first document upload; sent once per firm, guarded on the server),
  `client_added` (from `ca_client_added`) and `demo_booked` (counted as `generate_lead`, not double counted). All carry
  the campaign tags.
- `sales_rep` (the credited handle, for example `vaibhav`) is sent on `sign_up`, `trial_started` and the demo events.
  No email, phone or firm name is ever sent, and GA `user_id` is not set.
- Tag values are tidied before sending (lower case, hyphens kept), matching the database.
- Google Ads conversions for `sign_up` and `trial_started` fire only with marketing consent and only when
  `VITE_GOOGLE_ADS_SIGNUP_LABEL` / `VITE_GOOGLE_ADS_TRIAL_LABEL` are set (see `DEPLOY.md`).

**GA4 admin steps (once):**
1. Admin, Events: mark `sign_up`, `trial_started` and `generate_lead` as **key events**.
2. Admin, Custom definitions: create **event-scoped** dimensions for `utm_content`, `utm_medium`, `utm_campaign` and `sales_rep`.
3. Explore, Free form: rows = `sales_rep`, values = the three key events, filter `utm_campaign` = `signups-dec26`.
4. Note: GA4 counts **consenting visitors only**. The Sales dashboard counts every sign-up from the database, so the two will differ; use the dashboard for who brought which firm.

## Set up in GA4 (Admin, about 10 minutes)
1. **Check it receives data:** Admin → DebugView. Open `https://www.fynhelp.com/?utm_source=test&utm_medium=test&utm_campaign=test&utm_content=test`,
   accept cookies, create a test account. You should see `page_view` and `sign_up` with `utm_content = test`.
2. **Mark key events:** Admin → Data display → Events → turn on **Mark as key event** for `sign_up`, `generate_lead`
   and `subscription_upgraded`. (Events appear after they have fired once.)
3. **Register the tags as custom dimensions** (this is what lets you report by `utm_content`):
   Admin → Data display → Custom definitions → Create custom dimension, scope **Event**, once each:
   | Dimension name | Event parameter |
   |---|---|
   | Campaign content | `utm_content` |
   | Campaign source (event) | `utm_source` |
   | Campaign medium (event) | `utm_medium` |
   | Campaign name (event) | `utm_campaign` |
   | Landing page (event) | `landing_page` |
   Data starts filling in from the day each is created, not backwards.
4. **Report:** Explore → Free form. Rows: *Campaign content*. Columns: none. Values: *Key events* (or Event count with the
   filter *Event name = sign_up*). Add *Campaign source (event)* and *Campaign name (event)* as extra rows to split by channel.

## Naming the links
The agreed links are in `docs/SOCIAL_TEAM_LINKS.md`. The rule: `utm_source` = where the link is posted,
`utm_medium` = kind of channel (`organic-social`, `paid-social`, `group`, `direct`, `referral`, `qr`),
`utm_campaign` = `launch-oct26`, `utm_content` = **who or which ad**. Lower case, hyphens, no spaces.
Meta fills the ad name in by itself with `{{ad.name}}`.

## Reading the results
Export from GA4 (Explore, free form, rows: source, medium, campaign, content; values: sessions, key events; Download CSV), then:

    node scripts/ga4-campaign-report.mjs export.csv --campaign launch-oct26

It prints sessions, sign-ups and conversion by source and medium, by person and ad, and the best and weakest channels.
Rows with fewer than 30 sessions are marked "low sample" and never ranked.

## Things to know
- **Cookie consent:** a visitor who declines cookies is not tracked, so GA4 counts are lower than real sign-ups.
  For exact numbers by source, store the tags with the account (not built yet; ask).
- **Standard reports** also split by *Session manual ad content* from the landing URL. The custom dimensions above
  are more reliable because the tags are sent with the sign-up itself, even if the visitor signs up days later.
- A "thank-you page" is not needed: the `sign_up` event fires when the account is created.
