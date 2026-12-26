# Audit & Remediation Roadmap — 2026-12-26

Full-repository audit (code review, bugs, security, performance) and the plan for fixing what it
found. Each item has evidence, a fix, and a check that tells you it is done.

**Evidence labels**

- **Reproduced** — triggered against a running API + PostgreSQL 16 + Redis on the unmodified tree.
- **Measured** — timed with a benchmark on the unmodified tree.
- **Read** — established from the code; not executed.

**Status labels**: ☐ open · ☑ fixed and verified · ◐ partly done (see note) · ✋ needs the owner

**Baseline (before any change):** build, type-check, lint, unit tests, format and stylelint all
passed. The defects below are therefore _not_ caught by the existing suite, so every fix adds a test
that is.

---

## P0 — Fix first

| ID   | Type            | Finding                                                                                                                                                                                                                                                        | Evidence             | Fix                                                                                                                              | Done when                                                                          | Status |
| ---- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------ |
| P0-1 | Security (DoS)  | Any signed-up user can hang the whole API with one event: `INTERVAL=-1` loops forever inside `rrule.js`, and other accepted rules (`FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30`, a start date in year 0001) burn 2–6 s of CPU per read                                 | Reproduced, measured | Strict RRULE allow-list on write; bounded, fast-forwarded expansion on read so already-stored rules are harmless too             | Hostile rules get 422; a stored hostile rule cannot stall a listing                | ☑      |
| P0-2 | Bug (data loss) | Editing a recurring event corrupts the series. The drawer loads the _parent_ and re-submits its first date: "this event" jumps to the series' first day, "this and following" restarts at the original start, and dragging with "all" erases earlier instances | Read                 | Drawer edits the clicked occurrence and sends only changed fields; API treats a series-wide move as a delta from that occurrence | Each scope × (drawer, drag, keyboard) leaves the other occurrences where they were | ☑      |
| P0-3 | Bug             | Recurrence is expanded in UTC. A weekly 9 am New York meeting moves to 10 am/8 am when the clocks change, and "every Monday" at 9 pm is evaluated on the wrong weekday                                                                                         | Reproduced           | Store the series' IANA timezone (migration 0003, back-filled from the user's profile) and expand in local wall-clock time        | Local time and weekday are stable across DST in both hemispheres                   | ☑      |

## P1 — High

| ID    | Type        | Finding                                                                                                                                                           | Evidence   | Fix                                                                                                    | Done when                                                       | Status |
| ----- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- | ------ |
| P1-1  | Security    | An RRULE containing a line break is accepted and written verbatim into the exported `.ics`, injecting arbitrary calendar properties                               | Reproduced | Covered by the P0-1 allow-list; the ICS writer also refuses control characters                         | Line breaks get 422                                             | ☑      |
| P1-2  | Security    | Live-update (SSE) streams survive logout, session revocation and password change, so a revoked device keeps receiving event data                                  | Reproduced | Track the session behind each stream; close on revoke/logout/password change and re-check periodically | Stream closes when its session is revoked                       | ☑      |
| P1-3  | Security    | On a shared browser, push notifications stay bound to the first account that subscribed; logging out does not unsubscribe                                         | Reproduced | An endpoint belongs to one account at a time; client unsubscribes at logout                            | Second account's subscribe removes the first's row              | ☑      |
| P1-4  | Bug         | Editing one occurrence twice throws away the first edit                                                                                                           | Reproduced | Merge overrides                                                                                        | Both edits present                                              | ☑      |
| P1-5  | Bug         | An occurrence moved to another week/month disappears from every view                                                                                              | Reproduced | List overrides that land inside the window even when their original date is outside it                 | Moved occurrence is listed at its new date                      | ☑      |
| P1-6  | Bug         | Changing a series' time resurrects deleted occurrences and drops single-occurrence edits, because both are matched by exact timestamp                             | Reproduced | Match by local calendar day; carry both along when the series moves to another day                     | Deletions and edits survive a series time change                | ☑      |
| P1-7  | Bug         | Deleting several occurrences at once loses some deletions (read-modify-write without a lock)                                                                      | Reproduced | Lock the series row                                                                                    | 6 concurrent deletes remove 6                                   | ☑      |
| P1-8  | Bug         | OAuth: login state cookies are never cleared and take precedence over account-linking cookies, so the documented "log in, then link from Settings" recovery fails | Read       | Pick the flow by which stored state matches the returned one; always clear cookies                     | Link succeeds with a stale login cookie present                 | ☑      |
| P1-9  | Reliability | The API never starts listening when Redis is unavailable, although it is written to degrade                                                                       | Reproduced | Do not block startup on the job queue; bound queue writes                                              | API serves requests with Redis down; `/health/ready` reports it | ☑      |
| P1-10 | Bug         | Reminders on a recurring event/task fire only for the first occurrence, and splitting a series drops them                                                         | Read       | Roll each reminder on to the next occurrence after it fires; copy reminders to the new series on split | Reminder re-arms for the next occurrence, skipping deleted ones | ☑      |
| P1-11 | Reliability | Both `.env.example` files set `DB_QUERY_TIMEOUT=30000`, but the code reads seconds → an 8-hour query timeout                                                      | Read       | Correct templates; clamp implausible values                                                            | Effective timeout is 30 s with either value                     | ☑      |
| P1-12 | Deployment  | The self-hosted Docker stack never creates the database schema, and the image has nothing to create it with                                                       | Read       | Bundle a migration runner; one-shot `migrate` service the API waits for                                | Runner migrates an empty database                               | ◐      |
| P1-13 | Deployment  | No SPA fallback for Vercel: opening `/reset-password?token=…` directly has no matching file. No Content-Security-Policy on the web app in either deployment       | Read       | `apps/web/vercel.json` with rewrites + headers; CSP in nginx                                           | Built app runs without violations under the policy              | ◐      |
| P1-14 | Deployment  | Pushes to `main` deploy to production without waiting for CI                                                                                                      | Read       | Run the CI workflow as a gate inside the deploy workflow                                               | Deploy job depends on CI job                                    | ◐      |

## P2 — Medium

| ID    | Type          | Finding                                                                                                                                                               | Evidence   | Fix                                                                                 | Status |
| ----- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------- | ------ |
| P2-1  | Security      | Password change and account deletion accept unlimited password guesses from a stolen session                                                                          | Read       | Dedicated limiter, 5 per 15 min per user                                            | ☑      |
| P2-2  | Security      | "Forgot password" waits for the email provider only when the account exists (timing reveals accounts) and logs unknown addresses in clear                             | Read       | Send in the background; stop logging the address                                    | ☑      |
| P2-3  | Security      | Changing the password leaves outstanding reset links valid                                                                                                            | Read       | Invalidate them                                                                     | ☑      |
| P2-4  | Security      | Lockout email is sent once per attempt past the threshold                                                                                                             | Read       | Send only on the attempt that crosses it                                            | ☑      |
| P2-5  | Bug           | Rate limiter counts rejected requests, so a retrying client never recovers and the Redis set grows without bound                                                      | Read       | Do not record rejected requests                                                     | ☑      |
| P2-6  | Bug           | Signup is not transactional; simultaneous duplicate signups return 500                                                                                                | Read       | Transaction; map the unique violation to the existing response                      | ☑      |
| P2-7  | Bug           | Account deletion returns 401 for a wrong password; its audit entry races the delete; OAuth-only users cannot delete their account at all                              | Read       | Use the common error code; await the audit; confirm by email instead                | ☑      |
| P2-8  | Bug           | Editing or deleting "this and following" from the first occurrence leaves an invisible series that search still finds                                                 | Reproduced | Remove the empty head                                                               | ☑      |
| P2-9  | Bug           | Search returns `2026-04-01 10:00:00+00`, which Safari cannot parse                                                                                                    | Reproduced | Return ISO 8601                                                                     | ☑      |
| P2-10 | Bug           | Completing one occurrence of a recurring task leaves `completedAt` empty; editing it twice creates duplicates; series deletion leaves exceptions                      | Reproduced | Set it; update in place; delete exceptions with the series                          | ☑      |
| P2-11 | Bug           | Ticking one occurrence of a recurring task marks the whole series done                                                                                                | Read       | Client completes the occurrence only                                                | ☑      |
| P2-12 | Bug           | Occurrence edits, splits, reorders and bulk actions do not reach other open tabs; live updates do not cross API instances                                             | Read       | Emit on every mutation; Redis pub/sub fan-out                                       | ☑      |
| P2-13 | Bug           | A database error after a reminder is claimed loses it; an email failure re-sends the push on every retry                                                              | Read       | Release the claim on any failure; send email before push                            | ☑      |
| P2-14 | Bug           | Task listing cuts off at 1000 rows in no particular order                                                                                                             | Read       | Deterministic order                                                                 | ☑      |
| P2-15 | Bug           | Deleting a category leaves single-occurrence edits pointing at it                                                                                                     | Read       | Move them to the default category as well                                           | ☑      |
| P2-16 | Bug           | `instanceDate` is not checked against the series, and exceptions per series are unlimited                                                                             | Read       | Verify the occurrence; cap at 500                                                   | ☑      |
| P2-17 | Bug           | ICS export: no timezone on recurring events, wrong value types for all-day events, single-occurrence edits missing                                                    | Read       | Correct TZID/DATE values; export overrides                                          | ☑      |
| P2-18 | Bug (web)     | Optimistic edits change every visible occurrence until the refetch                                                                                                    | Read       | Match on occurrence as well as id                                                   | ☑      |
| P2-19 | Bug (web)     | A moved occurrence is also shown on its original day                                                                                                                  | Read       | Group by actual start                                                               | ☑      |
| P2-20 | Bug (web)     | A reminder chosen while editing an existing item is silently dropped                                                                                                  | Read       | Save it                                                                             | ☑      |
| P2-21 | Bug (web)     | "Duplicate" gives no feedback on failure, does not refresh, and copies the series' first date                                                                         | Read       | Use the create mutation with the occurrence's times                                 | ☑      |
| P2-22 | Bug (web)     | Recurrence builder may not load an existing rule and formats dates in the browser's timezone                                                                          | Read       | Initialise when opened; use the profile timezone                                    | ☑      |
| P2-23 | Bug (web)     | Calendar days, "today" and new items follow the browser's timezone, so with another profile timezone they land on the wrong day                                       | Read       | Convert to and from the profile timezone in one place                               | ☑      |
| P2-24 | Bug (web)     | Dragging an event that runs past midnight, or an all-day event, shortens or shifts it; tasks cannot be dragged from the panel to the calendar at all                  | Read       | Move by the distance dragged; one drag-and-drop context                             | ☑      |
| P2-25 | Bug (web)     | The drawers re-submit every field, including ones changed elsewhere meanwhile, and a background refetch resets what is being typed                                    | Read       | Send only changed fields; read the defaults once                                    | ☑      |
| P2-26 | Bug (web)     | `a < b` in a description loses everything after `<`; `Q&A` comes back as `Q&amp;A`                                                                                    | Read       | Convert between text and the stored HTML                                            | ☑      |
| P2-27 | Bug (web)     | Search hides matches in descriptions and locations, because the dialog filters the server's results again                                                             | Read       | Turn the second filter off                                                          | ☑      |
| P2-28 | Bug (web)     | A server outage redirects to the login page; a chunk that fails to load after a deployment replaces the whole app                                                     | Read       | Only a 401 means signed out; a boundary per overlay                                 | ☑      |
| P2-29 | Bug (web)     | The delete-account form cannot be completed by accounts without a password, and they are offered a password change that always fails                                  | Read       | Confirm by email; explain how to set a password                                     | ☑      |
| P2-30 | Bug (web)     | A bulk action also reaches tasks that were ticked and then hidden by a filter; more than 100 tasks are refused                                                        | Read       | Limit it to visible tasks; send batches                                             | ☑      |
| P2-31 | Bug (web)     | Week start and 12/24-hour preferences are ignored in most views; the mini-calendar always starts on Sunday                                                            | Read       | Read them everywhere                                                                | ☑      |
| P2-32 | Bug (web)     | Live updates missed while disconnected are never fetched                                                                                                              | Read       | Refetch on reconnect                                                                | ☑      |
| P2-33 | Privacy (web) | Recent searches, hidden calendars and reminder defaults of one account remain for the next one on the same browser                                                    | Read       | Clear on sign-out and when another account signs in                                 | ☑      |
| P2-34 | Bug (web)     | Links in reminders (`?date=…&view=day`) open the current month                                                                                                        | Read       | Read them in the calendar route                                                     | ☑      |
| P2-35 | Accessibility | Over 300 tab stops in the week view, tasks cannot be reordered by keyboard, unnamed selects, focusable controls that stay invisible, Escape closes everything at once | Read       | One stop per day, arrow keys, labels, visible on focus; dialogs close one at a time | ☑      |

## P3 — Low

| ID    | Type        | Finding                                                                                                                                   | Fix                                                          | Status |
| ----- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------ |
| P3-1  | Security    | Session comment promises an absolute expiry that does not exist; sessions slide indefinitely                                              | Enforce an absolute maximum age                              | ☑      |
| P3-2  | Deployment  | nginx caches `sw.js` for a year as immutable, so service-worker fixes would not reach users                                               | `no-cache` for `sw.js`                                       | ☑      |
| P3-3  | Bug         | Push notifications reference an icon that is not in the build                                                                             | Ship the icon                                                | ☑      |
| P3-4  | Security    | Third-party deploy actions are pinned to tags, not commits                                                                                | Pin to commit SHAs                                           | ✋     |
| P3-5  | Maintenance | Unsent reminders of deleted items are never cleaned up                                                                                    | Add to the cleanup job                                       | ☑      |
| P3-6  | Docs        | `SESSION_SECRET` is required but unused; SPECS describes a per-user global limit while the code limits per IP                             | Align code and docs                                          | ☑      |
| P3-7  | Security    | Two moderate advisories in the dependency tree                                                                                            | Override/upgrade                                             | ☑      |
| P3-8  | Performance | 300 kB gzip entry bundle                                                                                                                  | Split heavy routes/vendors out of the entry file             | ☑      |
| P3-9  | Bug (web)   | A new reminder notification replaces the previous one, and clicking one can fail silently in a tab opened before the worker was installed | No shared tag; fall back to a new tab                        | ☑      |
| P3-10 | Bug (web)   | The session list shows Android devices as Linux and iPhones as macOS                                                                      | Test for phones first                                        | ☑      |
| P3-11 | Bug (web)   | The timezone list lacks UTC and alternative zone names, leaving the select empty for users who have one                                   | Always include the current zone and UTC                      | ☑      |
| P3-12 | Performance | The password strength meter's dictionary is 398 kB gzip                                                                                   | Already loaded on demand, and only while choosing a password | ☐      |

---

## Outcome

Everything marked ☑ is fixed. Regression tests are in the unit suites next to the code and in
`e2e/api/audit-regressions.spec.ts` and `e2e/ui/audit-regressions.spec.ts`. Without a test of their
own are the configuration and documentation items, clicking a notification (P3-9) and the timezone
list (P3-11).

**Verified here** — build, type-check, lint, format and unit tests; the full Playwright suite in
Chromium against the production build of the web app, served with the headers from
`apps/web/nginx/security-headers.conf` (plus the local API as an allowed origin); the 15 probes that reproduced the original defects; the
migration runner against an empty database.

**Not verified here (◐)** — nothing could be deployed or built as a container in this environment:

- P1-12: the migration runner works, but the Docker images and the compose stack were not started.
- P1-13: the policy was tested against the built app, but not on Vercel. It allows any `https:` API;
  replace that with the real API origin once it is fixed.
- P1-14: the deploy workflow has not run since it was changed.
- The OAuth round trip was tested with mocked providers, not with Google or GitHub.

**Needs the owner (✋)**

- P3-4: pin `amondnet/vercel-action` and `bervProject/railway-deploy` to commit SHAs. The SHAs could
  not be looked up from here; both actions receive production credentials.

**Left open (☐)**

- P3-12: replacing `zxcvbn` with a smaller estimator is a product decision, as the scores change.

**Before deploying** — migration `0003_recurrence_timezone` adds a `timezone` column and fills it for
existing series from their owner's profile. From then on those series keep their local time across
DST, so occurrences on the other side of a clock change move by an hour compared to before.
