# Production recovery and observability — approved engineering sequence (design v1.0)

**Status: DESIGN / GitHub preflight only. Not deployed to bound Google Apps Script.**  
**Production write permission: NOT GRANTED.** Never assume a GitHub commit, test, or a successful dry run updates the live Apps Script project.

## Scope and authoritative assets

- Production: **the existing spreadsheet-bound Apps Script project** attached to the existing Form Responses spreadsheet. Do not create a replacement project or a separate Booking History.
- Public GitHub source: `src/Code.js`, `src/CalendarSync.js`, `src/CalendarTriggerMonitor.js` (Maps to production `CalendarTrigger.gs`), `src/CalendarTriggerAuto.js` (Maps to production `CalendarTriggerAuto.gs`), `appsscript.json`.
- The provided production snapshot has TWO full `var TBLCalendar = (function(){...})();` declarations: one in `CalendarSync.gs` (old v0.6), another pasted inside `CalendarTriggerAuto.gs` (v0.7). Both contain Calendar public functions. This is **not** a safe deployed state, regardless of which version currently appears to execute.
- Intake `Code.gs` was repaired privately from a missing `handleFormSubmit` reference to `onFormSubmit`; the exact live full file must be re-exported before any deployment. Do not overwrite this repair with older GitHub code.
- Production sheet already has 8 baseline registry rows. Preserve their content, keys and `TBL_AUTO_SYNC_BASELINED_AT`; never re-baseline, delete or re-key Registry.
- Private production acceptance cases must be referenced only by anonymous case IDs in this public document. Actual customer/pet names and event dates remain in private verification notes.

## Non-negotiable invariants

1. Only ONE `TBLCalendar` declaration (in `CalendarSync.gs`); one top-level function for each of `calendarDryRun`, `calendarAutoSync`, `calendarSafeWriteOnce`, `baselineCalendarBookings`.
2. `CalendarTriggerAuto.gs` contains trigger install/check/disable only. `CalendarTrigger.gs` contains dry-run trigger management only.
3. Preserve `onFormSubmit` and the existing spreadsheet-form response processing; never run it manually without a genuine event.
4. `calendarDryRun` may write the private dry-run worksheet but must not create, modify or delete Notion pages.
5. All Notion booking writes are **create-only**, with lock, uniqueness/overlap checks, `PENDING` before POST, uncertain response to `WRITE_UNCERTAIN` (no blind retry), per-run limit 2, baseline and calendar binding gates.
6. A Rover Request is context, NEVER by itself a confirmed booking. Require one matching finalized event (pet/service/start/end local clock and dates), validate exact/owner-confirmed identity in Notion; otherwise review. Non-matching or unsupported formats must be visible as diagnostics, not silently counted as unrelated.
7. A Notion `Inquiry` status is not approval or completion. No automatic status change, cancellation, edit, or payment inference in this rollout.
8. Customer PII, calendars IDs, profile data, emails, aliases, and execution logs remain private. GitHub receives synthetic tests only.
9. Production code rollout is an **atomic set of interdependent file changes**, with full rollback backup, not an ad hoc copy of one file.
10. A completed GitHub change is labeled **CODE ONLY**, never **PRODUCTION COMPLETE**, until the spreadsheet-bound project, its triggers, and data have been independently verified.

## Operational experience: no silent reviews

**Visible, private Review Queue** (`_Booking Review Queue`) created only after explicit rollout. Include:
- A stable internal review key (Calendar Event Key or a separately namespaced incident key), source, pet, service, start/end dates and times, reason code, specific next action, severity, first seen, last seen, occurrence count, owner-assigned status, resolution metadata, next reminder/alert timestamp.
- Distinct states: `OPEN`, `IN_PROGRESS`, `RESOLVED`, `IGNORED`. Never interpret a user-edit to a status cell as permission to call Notion POST. Resolution means confirm the underlying action succeeded.
- **Upsert** on stable key + reason category; no hourly duplicate rows. Reopen resolved incidents if condition recurs or changes. A stable event key may survive reschedules, so refresh event details and reason in place.
- Never store full Rover descriptions, conversation contents, customer phone numbers, or private calendar URLs in notification text or GitHub. The private Sheet may store minimal fields necessary to resolve the issue.
- Track explicit **parse failures on the configured Rover calendar** separately from unrelated/direct personal events. Exclusions are not proof that no bookings were missed.
- Keep Registry as the authoritative write/duplicate ledger, not the user-editable Review Queue. Do not allow user edits to Registry.

**Alerts (separate from normal booking logic):**
- On a *new actionable review* or materially escalated incident, send a concise email to the explicitly configured owner address (`TBL_ALERT_EMAIL`, a private Script Property). Do not infer an email from Google account or commit one to GitHub.
- Use an append-only notification ledger / persisted alert fingerprint. Update notification-sent state **after** successful send; on uncertain mail result avoid spamming and mark for reconciliation.
- An open-queue daily digest provides a fallback and reduces alert fatigue. No empty daily digest by default. A pre-arrival escalation should be measured relative to local pickup/drop-off times (e.g., within 48h).
- Notification transport errors may **never** create or authorize Notion Booking; log incident state and retry with caps.
- For `WRITE_UNCERTAIN`, `PENDING` too old, duplicate key, changed calendar binding, or fatal scan failure: high severity and explicit human action; never auto-retry writes.
- **Critical limitation:** An alert function in the *same* Apps Script project cannot reliably survive a top-level initialization error (e.g., the earlier `handleFormSubmit` failure). Therefore the health monitor must use an **independent Apps Script project or an external monitored service**; do not claim a same-project hourly monitor is independent.

**Independent health heartbeat (new private component, later gate):**
- The main project writes a non-sensitive success heartbeat after its successful dry run and sync scan, including version identifier, last-success time, processed/review count and exception category. A writer disabled by policy is distinct from a crashing writer.
- A separate monitoring project reads the heartbeat/Sheet via explicitly granted least-privilege access and alerts for stale success, missing trigger, and repeated failures, with alert deduplication.
- Validate with a deliberately failing *synthetic or staging* setup, NOT by injecting a top-level exception into production. Email delivery itself requires a controlled end-to-end test. It is NOT built or enabled by this design document.

## Phased execution and exact gates

### Gate A — Production inventory, safety snapshot (READ ONLY initially)
1. Inventory all five Apps Script files and deployment metadata; privately export a dated full snapshot of **actual current** `Code.gs`, `CalendarSync.gs`, `CalendarTrigger.gs`, `CalendarTriggerAuto.gs`, `appsscript.json`.
2. Confirm Trigger handlers and count, last success/failure, names only of important Script Properties (and safe boolean values), plus calendar binding *match boolean*, not IDs or tokens.
3. Copy/export private Registry, Dry Run report and `_Customer Aliases` metadata; never put real sheet data into GitHub.
4. Verify current Notion Booking History schema and linked customer/pet relations using private read-only access.
5. Record Git commit and production snapshot checksum. **Exit criterion:** exact rollback source available, no unknown write triggers, baseline preserved.
6. **Action if risky:** set `TBL_AUTO_SYNC_ENABLED=false` in private Script Properties before code changes, and remove/disable only its time trigger if needed; preserve Form trigger and dry run.

### Gate B — Consolidate source, *no production changes*
1. Review the current GitHub Rover parser; do not assume unit tests prove real-description correctness. Extract a redacted private fixture shape for integration tests, never commit customer data.
2. Consolidate the current v0.7 core and v0.8 parsing into **one** `CalendarSync.js`; trigger installers must not contain a core.
3. Add tests for module uniqueness, genuine timed event versus all-day Request dates, DST, title variants, lack of source data, duplicate requests, same pet name/different owner, Direct regressions, baseline skips, `WRITE_UNCERTAIN` and no retry.
4. Verify registry state transitions and cross-file handler references. **Exit criterion:** full `npm run verify`, static contract checks, and integration simulations pass.

### Gate C — Implement private Review Queue and notification infrastructure (code only)
1. Build minimal queue upsert and severity policy with no Notion writes.
2. Add notification deduplication, opt-in `TBL_ALERT_EMAIL`, daily digest and an explicit test email command that cannot act on bookings.
3. Build/configure independent health monitor separately. Avoid circular dependency with the core that it monitors.
4. **Exit criterion:** synthetic tests show one incident/one first alert, no duplicate spam, escalation, resolve/reopen, intentional parser error, and a missed-heartbeat alert.

### Gate D — Controlled deployment into **spreadsheet-bound Apps Script**
1. Confirm a backup and kill switch; pause automatic Notion creation; leave intake form trigger enabled.
2. Replace the live full Calendar core once; replace the currently duplicated `CalendarTriggerAuto.gs` with trigger-only manager; compare/retain the already fixed `Code.gs`; match `CalendarTrigger.gs` to the monitor installer. Verify **no duplicate top-level declarations**.
3. Preserve all private Script Properties, registry and current calendars. No `baselineCalendarBookings()` call.
4. Save; verify all handler functions appear, Trigger count unchanged unless intentionally paused, check version marker. **Exit criterion:** program loads and performs dry-run with writes disabled.

### Gate E — Production READ-ONLY acceptance
1. Run `calendarDryRun()` and compare flagged Rover events and Direct events; review redacted report privately.
2. Rover private case R1: exactly one request-to-final match or an explicit, actionable reason why not. Alias verification may still be needed.
3. Direct private case D1: remains Direct Boarding; review any `POSSIBLE_OVERLAPPING_BOOKING`, do not force creation.
4. Check queue + email, health heartbeat monitor, no Notion mutation, and no duplicate queue rows after repeated runs.
5. **Exit criterion:** operator can see and resolve every meaningful failure, not just `REVIEW` in a hidden tab.

### Gate F — Historical reconciliation, MANUAL approval per booking
1. Do NOT rescan and blindly backfill preexisting Calendar events. Distinguish `BASELINE`, `EXISTING`, `REVIEW`, `PENDING`, `CREATED`, `WRITE_UNCERTAIN`.
2. For each allowed case, verify exact customer/pet relation and that an equivalent Notion Booking is absent. Obtain explicit per-booking approval.
3. Record the reconciliation in private Registry and queue with a stable key. No blind retry, no updating/deleting bookings.
4. **Exit criterion:** audited number of created/unchanged/reviewed pages matches Notion readback.

### Gate G — Enable and monitor
1. With user approval, enable automatic creation after all gates pass, keeping `TBL_AUTO_SYNC_BASELINED=true` and unchanged binding.
2. Verify each hourly dry run, hourly auto sync, daily digest, alerting, and independent heartbeat over a planned observation period.
3. Require at least one *new, safely matched synthetic/private controlled* event that may pass real Notion write tests only with explicit permission; verify idempotency.
4. **Exit criterion:** recent success timestamps, zero silent actionable issues, zero duplicate booking writes, documented rollback.

## Rollback / stop conditions

- **Stop before deployment** on missing backup, conflicting global names, unconfirmed recipient, unknown Schema changes or inability to safely gate auto writes.
- **Stop before enabling auto-write** on unmatched Rover requests, unreviewable duplicate Notion bookings, absent alert recipient, missing independent health alert, missing Registry, or failing tests.
- During a regression, first set `TBL_AUTO_SYNC_ENABLED=false` and disable write trigger; restore the exact previous **source** version, but do not rollback/decrement Registry or delete Notion pages. Compare any pages created between versions separately.
- Automatic mail alerts and review queue are **operational features** requiring tests and private deployment; this document alone does not activate them.

## Progress and evidence log

| Work | Status | Evidence |
| --- | --- | --- |
| Live sheet read-only audit | DONE (prior observation) | Registry has eight `BASELINE` rows; one Direct REVIEW at last read |
| Form initialization root cause | REMEDIATED BY OWNER, verified dry run | `calendarDryRun` completed Nov 29, 2026 |
| Duplicated `TBLCalendar` | CONFIRMED IN USER-SUPPLIED EXPORTS | Both v0.6 and v0.7 snapshots define it |
| GitHub module boundary test | IMPLEMENTED; CI pending verification at time of writing | `tests/module-boundaries.test.cjs` |
| Current live complete code backup | NOT YET VERIFIED | Must read fresh Apps Script export |
| Review Queue / email / independent monitor | DESIGN ONLY | No live changes |
| Production deployment | NOT STARTED | Requires all relevant gates |
| Private Rover case reconciliation | NOT STARTED | No Notion write authorized |

## Why this is operationally feasible

The private Sheet is already a bound execution data store; Apps Script can upsert review rows and send email with built-in services. The existing modules already have a registry, dry run, event identity and write gates. An independent heartbeat monitor is essential because a broken production script cannot reliably notify anyone of its own initialization failure. The cost is one additional small monitoring project or provider, and the workflow remains intentionally create-only.

**Known limitation:** new files in GitHub do not update the deployed spreadsheet-bound Apps Script. No Apps Script API connector is available in this session for project-code deploy, trigger queries or execution log reads. Production must be deployed through a verified, explicitly approved private workflow (manual controlled copy or an authenticated local clasp client); never ask the owner to paste credentials.
