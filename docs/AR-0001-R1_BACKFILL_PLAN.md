# AR-0001-R1 backfill plan for 2569 (CE 2026)

Status: **plan only.** Nothing in this document has been run. The dry run is read-only; the apply step is not
implemented and needs its own approval. The document holds totals only: no names, codes or remarks.

## 0. Why a backfill

PR #148 changes how new scans are classified. Rows already stored for 2569 were computed under AR-0001
(positional first/last scan), so they still carry the old answers (for example a lone afternoon scan stored as a
late check-in). Holiday recalculation keeps such rows on AR-0001 (`legacyRowsKeptOnOldRule`), so they do not change
by themselves. Only a deliberate backfill moves them to AR-0001-R1.

## 1. Order of approvals

1. Deploy PR #148 (owner). The PR itself is merged (`e662e14`, 2026-12-08); the **deploy** is what is still pending, and without it nothing below can run.
2. Run the read-only dry run (section 2) and review the totals with the owner.
3. Approve the backup and maintenance window (section 3).
4. Approve the apply step (section 4). **Not implemented yet**; it is a separate change that needs its own review.

## 2. Read-only dry run

```
npm run attendance:r1-dry-run -- 2026
```

- Reads `daily_attendance`, `attendance_events` and approved leave. Prints totals only, per month and overall.
- The session is `SET SESSION TRANSACTION READ ONLY` and `START TRANSACTION READ ONLY`, and every statement is
  checked against a SELECT-only pattern, so even a bug cannot write. There is no apply flag (`--apply` is refused).
- Output fields: rows planned, unchanged, skipped (manual correction, already R1, no raw scans), per-field change
  counts (check-in, check-out, late minutes, early minutes, to admin review), late days before and after, missing
  check-in and check-out days after, days with stray scans.
- Run it inside the backend container on the production server, with the database account used for reads. Keep the
  output on the server; share totals only.

Expected totals from the earlier simulation (Jan–Nov 2569, window rule, approved leave applied): late 1,407,
early 19, missing check-in 183, missing check-out 423 (209 / 456 if leave gave no exemption). October: late 106,
missing check-in 18, missing check-out 37, early 2. About 207 afternoon-only rows change. 11 stray scans on 11
days, all in November. 0 admin-review days. If the dry run differs materially from these, stop and investigate
before anything else.

## 3. Backup (before any write)

1. Announce a short maintenance window; pause HIP imports (the import lock must be free).
2. Take both dumps into `/home/rae_admin/backups/attendance-v2/`, named with the date and `pre-r1-backfill`:
   - a full dump: `mariadb-dump --single-transaction --routines --triggers <db> | gzip`;
   - a targeted dump of `daily_attendance` and `monthly_summary` (smaller, used for the rollback).
3. Write a SHA-256 checksum next to each file and verify it. Restore the targeted dump into a scratch database
   once and compare row counts before relying on it.
4. Record the row counts and the sum of `late_minutes` per month; these are the "before" numbers.

## 4. Apply design (not implemented; needs separate approval)

- Month by month, in the order of the calendar, under the existing import lock.
- For each stored day, call `deriveDay` from raw scans. It refuses manual corrections (409
  `MANUAL_ATTENDANCE_PROTECTED`), so manual rows are skipped by construction and are counted, not changed.
- Skip rows already on AR-0001-R1 and rows without raw scans (the plan counts them). Re-running is safe and
  resumable: a finished row is skipped the next time.
- Monthly summaries are re-derived by `recordDay` after each month.
- Stop at the first unexpected error; do not continue past a failed month.
- Raw events are never touched (append-only).

## 5. Verification after apply

- No row with `source_system` of API or MANUAL_CORRECTION changed (compare to the "before" dump).
- Every derived row now carries AR-0001-R1.
- Monthly totals equal the sum of the daily rows.
- The totals equal the dry-run output for the same month. Any difference is a stop.
- The report page and the analytics page show the same totals as the dry run.

## 6. Rollback

- Criteria: totals differ from the dry run, a manual row changed, or the owner is not satisfied with the result.
- Method: in a maintenance window, stop the backend, restore `daily_attendance` and `monthly_summary` from the
  `pre-r1-backfill` targeted dump, re-derive the monthly summaries, verify counts against the "before" numbers
  from section 3, then restart. The full dump is the fallback if the targeted restore fails.
- Rolling back the code (the PR #148 deploy) is separate; after a data rollback the old rows are consistent with
  either version because holiday recalculation keeps old rows on their own rule.

## 7. Risks

- **Open-day rows:** a day that is still open has no check-out judgement. Run the apply after midnight, never
  during a working day.
- **Legacy rows after a partial run:** rows not yet backfilled stay on AR-0001 and are intentionally left alone by
  holiday recalculation.
- **Leave decisions later:** once rows are on R1, an approved, rejected or changed leave re-evaluates that day from
  raw scans automatically (manual rows are never overwritten). There is no code path for removing a leave record
  yet; the hook is reusable when one is added.
- **Stray scans:** the 11 stray scans (all in November) are listed for admin review; the window edges (inclusive
  12:00 / 14:00 and 05:00 / 23:30) are an assumption to confirm against HIP before the apply.
- **Admin-review days** are stored as pending and are not counted as late, missing or present until reviewed.
