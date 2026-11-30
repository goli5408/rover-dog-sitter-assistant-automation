# Rover request ↔ finalized calendar event matching (v0.8)

## Purpose
Rover's actual calendar subscription event titles can be `Dog: Boarding request` and `Dog: Boarding`, unlike the legacy `Dog / Owner: Boarding` convention. Request event descriptions may contain owner display name and exact drop-off/pickup times even when Calendar represents the request as an all-day event.

The v0.8 patch in `src/CalendarSync.js` supports both conventions. It **does not** make any live changes to a private Apps Script project until deliberately deployed there.

## Matching behavior
- Request events do **not** create Notion bookings. They are context for the finalized event.
- Rover's short title (`Dog: Service`) is accepted only from the explicitly configured Rover subscription calendar.
- The finalized booking may be **TIMED** or **ALL_DAY**. A timed booking requires precise local clock times from the matching request; an all-day booking is matched by date span and does not invent pickup/drop-off clock times.
- Pet name, service and start/end calendar dates must match exactly. For **TIMED** bookings, both local clock times must also match exactly; for **ALL_DAY** bookings, clock times are optional. Google Calendar all-day end dates are converted from exclusive to inclusive first.
- Exactly one request must match; zero or multiple matching requests require review. No arbitrary tie-breaking.
- An owner name parsed from the request is still checked against the existing Notion Customer/Dog relationship, including only explicitly verified aliases. Abbreviated owner names are **not** automatically treated as exact names.
- The final booking event, not the request, supplies the stable `Calendar Event Key`; existing overlapping and keyed Notion bookings still block duplication.
- Existing Booking Status semantics remain unchanged: new records start as `Inquiry` and are never treated as confirmed, paid, or completed solely because a calendar event exists.
- No updates or deletions of Notion pages are introduced by this change.

## Privacy and boundaries
Only fictional data belongs in public tests. Actual request descriptions contain owner names and conversation URLs and must never be committed to GitHub, public troubleshooting logs, or exported care cards. An isolated manual test in private Apps Script is needed before enabling writes. Source code and CI tests alone do not confirm live integration.

## Production validation checklist
1. In the **private** Google Apps Script project, verify existing versions and triggers. Do not overwrite unrelated local customizations.
2. Update `CalendarSync.gs` to the reviewed version from `src/CalendarSync.js`; leave `NOTION_TOKEN`, real calendar IDs and other secrets only in Script Properties.
3. Run `calendarDryRun()` first. Check `_Calendar Sync Dry Run` for the target *confirmed* event and its `Action`/`Reason`. If an abbreviated owner is not a verified alias, expect `OWNER_ALIAS_UNVERIFIED` (review needed).
4. Check `_Calendar Sync Registry` for the event's state, especially `BASELINE`, `PENDING`, `CREATED`, `REVIEW` and `WRITE_UNCERTAIN`; do not blindly reset the baseline or re-run uncertain writes.
5. Confirm `checkCalendarAutoSyncTrigger()`, the latest Apps Script `Executions`, and whether the event's original creation time precedes `TBL_AUTO_SYNC_BASELINED_AT`. A pre-existing event is intentionally not auto-backfilled.
6. If one historic missing booking needs migration, first verify the absent Notion record and its exact owner/pet relation privately. Use a *separate*, explicit one-record reconciliation procedure; do not modify the baseline or remove registry rows to force a create.
7. A private, synthetic *new* Rover request/final event pair may be tested before automatic writes are considered reliable. No test should email, notify, or create a real Rover reservation.

## Current limitation
The request description parser relies on English owner phrasing of the form `<Owner> has sent you a booking request ... Starts Friday, January 15 from 8:30 AM Ends Tuesday, January 19 from 8:30 AM`. If Rover changes its wording and an owner cannot be identified uniquely, the event goes to review instead of auto-creating. An ALL_DAY finalized event can match a request without clock times, but **not** without a unique request owner and verified Notion customer/dog relation. The current matcher requires the request and finalized event to have the same calendar date boundaries. Daylight-saving offset conversion uses the actual timed event local timezone; date formatting is America/Los_Angeles, consistent with the existing project.

The bulk automatic scan remains bounded (past 40 / future 100 days), max two creates per run, and conservative matching/fail-closed safeguards are preserved.
