# STATUS — 2026-12-21 (supersedes the 2026-12-17 section below where they differ)

**Gate:** `DAY_20261221_CLOSED`. `main` `75f8e86` (PR #162) is **deployed**: backend `dark-75f8e86`, frontend
`index-DbfxKYnv.js`, schema through `042_employee_end_date.sql`. Day summary:
[`../reports/EOD_2026-12-21.md`](../reports/EOD_2026-12-21.md).

- PRs #155–#162 are live: people form, audited role changes, `sso:link`, "not counted in attendance reports", admin with
  organization scope, employment end date.
- The three division committees are set, seat 4 included. No leave request has been filed yet.
- Attendance is imported up to 2026-12-08. All 10,901 daily rows are still on AR-0001; the read-only R1 dry run was done
  (218 rows would change) and **no backfill was run**.
- 16 December 2026 is an approved special holiday (D-2026-12-21-01).

**Rollback of the last deploy:** restore `docker-compose.yml.bak-pre-75f8e86` and recreate the backend, restore the contents of
`frontend-dist.prev-75f8e86`, and only then run `database/rollbacks/042_employee_end_date.down.sql`. It drops the recorded
end dates.

---

# STATUS — 2026-12-17 (supersedes the 2026-12-08 section below where they differ)

**Gate:** `DAY_20261217_CLOSED`. `main` `0daa418` (PR #153) is **deployed**: `prod-dark` runs backend
`dark-0daa418`, frontend bundle `index-CQCc1Od7.js`, schema through `039_leave_approval_committee.sql`. Health,
the public bundle and the new routes (401 without a token) were checked through the public domain; backend log clean.

**What reached production today.** PR #153 (leave approval committee) and, because they were already on `main` and
never deployed, **#148 (AR-0001-R1 scan windows)** and **#151 / #152 (online leave requests)**. Migrations 038 and 039
were applied for the first time (038 had never been in production; no leave request existed, so nothing was legacy).
**No backfill, import or recalculation was run:** stored attendance rows are unchanged; rule R1 applies to scans
imported and days re-derived from now on.

## Leave approval committee (PR #153, migration 039)

| Item | Implemented |
|---|---|
| Seats | 1 ผู้ตรวจสอบระดับงาน/สาขา/หลักสูตร → 2 หัวหน้าผู้ตรวจสอบระดับหน่วยงาน → 3 ผู้บังคับบัญชาระดับต้น (เห็นชอบ) → 4 ผู้บังคับบัญชาระดับสูง (อนุญาต, final) |
| Set by | the owner (ADMIN) per กอง at `/leave/committee`; audited in `leave_approval_committee_audit`; one person, one seat per กอง |
| Empty seats | 1–3 are skipped; **seat 4 is required**, else filing returns `409 COMMITTEE_NOT_CONFIGURED` |
| Snapshot | the committee is copied into `leave_request_stage` when a request is filed; later changes never move it |
| Who decides | the person on the snapshot at the stage the request waits at, or an ADMIN; MANAGER / EXECUTIVE have no power unless seated |
| Effect | only the final approval writes approved `employee_leave_record` rows (unchanged) |
| Form | PDF page 2 lists the committee with each seat's result and signature |

Tests at merge: backend 740 (0 fail, 30 skipped without a database), MariaDB 11.4 leave-request suite 9/9, CI 9/9.

## Not verified

- **Page 2 of the printed PDF was never viewed** (no PDF renderer on the host); tests only prove 2 pages and no error.
- No real SSO session exercised the request form, the committee page or the inbox on production.
- **Contract staff cannot file yet:** no committee is configured (all four committee tables are empty).

## Backups and rollback

DB `20261217-033924-pre-leave-committee.sql.gz`; `prod-dark/docker-compose.yml.bak-pre-0daa418`;
`prod-dark/frontend-dist.prev-0daa418`. Rollback = restore the compose file and recreate the backend, restore the
frontend directory contents. The new tables are additive and unused by the old backend.

---

# STATUS — 2026-12-08

**Gate:** `DAY_20261208_CLOSED`. Production unchanged: `prod-dark` still runs backend `dark-5b5ec41`
(GitHub `main` was `fd42650` at the time of writing, PR #147). No deploy, import, recalculation or production
write was made today; production was read with SELECT only.

**Post-merge correction (2026-12-08, after owner approval):** `main` is now `b032abc` — #148 (`e662e14`) then
#149 (`b032abc`). Production is unchanged (`dark-5b5ec41`); no deploy, no backfill.

**Goal (owner).** V2 reads device logs every 1–5 minutes, computes attendance, and serves the dashboard and the
monthly report without anyone opening HIP. V2 becomes the official record, and HIPezTime is retired, only after
V2 matches HIP for one full month. Until then V2 runs alongside HIP. The owner is the sole admin for time
corrections, and corrections are to be made in V2.

**Today the live path is still a HIP CSV export, uploaded or imported.** Pulling from the device is not built;
`docs/HIP_DEVICE_INGESTION.md` lists the SDK path as blocked on a vendor agreement.

**Also decided today:** 16 December 2026 is not an MJU holiday (recorded only; production still holds it as
`candidate`, unchanged). The repository stays public for now.

## Rule AR-0001-R1 (merged to `main` in #148, not deployed)

| Item | Implemented |
|---|---|
| Schedule | HIP "Daytime" for everyone: work 08:30–16:30, late grace 0, early grace 0 |
| Check-in | earliest scan in 05:00–12:00 |
| Check-out | latest scan in 14:00–23:30 |
| Other scans | kept raw, assigned to neither, listed for admin review |
| Removed | 5-minute merge, 12:00 cut-off, priority by HIP in/out type |
| Approved morning leave | earliest scan before 14:00 is the check-in; on time up to 13:00 |
| Approved afternoon leave | no missing check-out, no early leave |
| Leave not approved / awaiting | no exemption |
| Missing check-in | its own count; never added to late |
| Day close | check-out and early leave are judged only after midnight (Bangkok) |
| All scans outside the windows | "admin review" (stored as pending), not "no data" |
| No scans | unchanged behaviour |
| Manual corrections | never overwritten (409 `MANUAL_ATTENDANCE_PROTECTED`) |
| Leave approve / reject / change | the day is re-derived from raw scans |
| Holiday recalculation | rows stored under AR-0001 stay on AR-0001 |

**Assumptions still to verify:** the windows are inclusive at both ends (12:00 counts as check-in, 14:00 and
23:30 as check-out) — to confirm in HIP; everyone is on the Daytime schedule.

## PR #148

**Merged** into `main` as `e662e14` on 2026-12-08 (owner approval); CI 9/9 green on branch
`fix/ar-0001-r1-single-scan`, head `04af1e5`. **Not deployed**: production still runs `dark-5b5ec41`.
No backfill: rows already stored for 2569 remain on AR-0001. The backfill plan is
`docs/AR-0001-R1_BACKFILL_PLAN.md` on that branch; its dry run is read-only and has not been run; the apply step
is not written.

Tests on the branch: backend 677 pass, 0 fail, 2 skipped (without MariaDB files); frontend 32 pass; `vue-tsc`
clean. The full MariaDB suite shows no new failure against `origin/main`; the same 2 files fail on both (cause
not investigated). The new UI was checked by type-check and unit tests only, not on screen.

## Simulated effect (read-only, totals only)

| Jan–Nov 2569 under R1 | Late | Missing check-in | Missing check-out | Early leave |
|---|---|---|---|---|
| With approved leave exemptions | 1,407 | 183 | 423 | 19 |

October 2569: late 106, missing check-in 18, missing check-out 37, early 2. The owner's October report shows
late 103, missing check-in 19, missing check-out 41, early 2. The gap is not reconciled yet (next action).
11 stray scans on 11 days (all November); 0 admin-review days.

---

# STATUS — 2026-11-24

**Gate:** `DAY_20261124_CLOSED`. Next phase: real-world usage, then feedback, then targeted fixes.

**Production is the `prod-dark` stack.** GitHub `main` `5b5ec41` (PR #146). Backend image
`rae-attendance-v2-backend:dark-5b5ec41`, healthy. Frontend bundle `index-Bzby0xSx.js`, base
`/attendance-v2/`. Schema through `037_thai_holidays_2026.sql`.

PR #144 `30ddd1d`, PR #145 `9eea54d`, and PR #146 `5b5ec41` are merged. CI for #146 was 9/9 before merge.
The isolated rehearsal and the production run of `holidayRecalculateCli.js 2026 --confirm` both reported
22 approved dates and 0 protected monthly summaries. The 10 summaries previously held back differed only
by stored early-departure minutes of zero; those now match the daily rows. Employee, identifier, identity-link,
event, daily, and monthly counts stayed 52 / 52 / 49 / 19,896 / 10,275 / 569. No daily row falls on an
approved 2026 holiday, so day statuses remain present 8,683 and late 1,592. Expected working days follow
the weekday calendar minus the approved weekday holidays. `total_absent` stays 0. The 16 December entry
remains a candidate pending MJU verification.

Fresh backup before the production write:
`/home/rae_admin/backups/attendance-v2/pre-hip-holiday-deploy-20261124T073909Z.sql.gz` (mode 0600).
Gzip, completion marker, and a restore into an isolated database matched the live counts. The earlier
`pre-hip-holiday-20261124.sql.gz` was not overwritten. The confirmed command also wrote its own dump under
the private runtime backup directory. Rollback copies: `prod-dark/docker-compose.yml.bak-pre-5b5ec41`,
`prod-dark/frontend-dist.prev-5b5ec41`, image `dark-3c0615b`.

Public smoke: login page renders, `/attendance/analytics` returns to login, 68/68 frontend files return 200,
health/ready 200, unauthenticated analytics and holiday routes return 401. No employee session was used.
Real-user QA of the HIP upload and holiday panels remains.

The backup mount is in `prod-dark/docker-compose.yml`
(`/home/rae_admin/backups/attendance-v2/runtime` → `/var/lib/attendance-backups`). A missing backup
directory returns `BACKUP_UNAVAILABLE` before a dump; that rejection was run with `node --test` and
did not use production. No redeploy was required.

# STATUS — 2026-11-20: see `docs/STATUS.md` and `docs/reports/DAY_SUMMARY_2026-11-20.md` (`main` `3d38715`, backend `dark-4bd7790`). The page below is the 2026-11-19 closeout.

# STATUS — 2026-11-19 closeout (one page)

**Gate:** `RELEASE1_PRODUCTION_ACCEPTED`; Release 2 live. **GitHub `main`** `c9e856f` (PR #113) · **Production** `dark-c9e856f`.
**Production is LIVE** at https://raeservice.mju.ac.th/attendance-v2/ (the 2026-10-20 / 10-21 "FROZEN" state below is superseded).

> Session-level one-pager. Release-level page: `docs/STATUS.md`. Full day: `docs/reports/DAY_SUMMARY_2026-11-19.md`.

## Evidence levels

* **CODE_MERGED** — PR #100–#113 on `main`, CI green.
* **PROD_DEPLOYED** — live on Production, health/ready 200, backups + rollback kept.
* **SYNTHETIC_QA** — headless UI/RBAC runs on a throwaway restore with synthetic users; Production untouched.
* **REAL_USER_QA** — a real session on Production. Done only for the Release 1 UAT (2 accounts). **Not done** for Release 2 screens.

## What is true now (counts only)

| Item | Value |
|---|---|
| Employees / org memberships / identity links | 52 / 52 (15·17·20 across 3 divisions) / 49 |
| Events / daily / monthly | 19,896 / 10,275 / 569 — November partial (1–18 Nov 2026) |
| HIP-recorded leave | 670 records: 641 candidate (607.5 days, incl. 0.5-day AM/PM) + 29 needs_review; all `unverified` |
| Approvals / audit rows | 0 / 0 — nobody has used the review screen yet |
| Official leave / balances | 0 / 0 (no approval source; nothing deducted) |
| Schema | through migration 031 |

## Shipped on 2026-11-19

Release 1 accepted · Release 2 M1 org/team report (PDF/XLSX) · Thai-first UX · official org name · no absence presentation ·
daily attendance with names · monthly leave report · 3-division executive dashboard · 52 division memberships imported ·
HIP leave recovery (0.5/1.0 day, AM/PM, review flags) · November HIP imported through 18 Nov · partial-month notice ·
executive leave review/approval with audit.

## Do not

* Re-import any HIP file that is already imported (idempotent, but pointless); re-run completed audits.
* Treat HIP-recorded leave as approved leave, deduct balances, or present absence.
* Add or change employees, identity links, grants or memberships without a separate owner approval.
* Commit raw HIP data, rosters, names, review queues or anything under `database/local/`; never `git add docs`.

---

# Historical — STATUS 2026-10-20 (superseded, preserved)

**Gate:** `EMPLOYEE_MASTER_SCHEMA_RESOLUTION` (attendance evidence complete; employee schema blocked)
**Production:** **FROZEN.** Not claimed: Production Ready, BASELINE_VERIFIED, ARCHITECTURE_APPROVED.

> This file is the session-level status. `docs/STATUS.md` remains the release-level status page for the
> PR #50 line of work and was **not** overwritten by this session.

## Where the work is

| Item | Value | Label |
|---|---|---|
| FY2569 primary exports | **12 / 12 hash-attested** | VERIFIED |
| Normalized attendance dataset | **19,345 rows**, 0 loss, 0 duplicates | VERIFIED |
| Owner-confirmed employee master | 54 codes, 1 workbook, untracked (PII) | VERIFIED |
| Employee schema import | **BLOCKED** (email, name split, employee_type, employee_uid) | BLOCKED |
| Data-recovery tests | 40 / 40 pass | VERIFIED |
| Backend suite | 526 pass, 12 skipped, 0 fail | VERIFIED |
| VPS-A / VPS-B | untouched this session | UNKNOWN (live state) |
| `origin/main` at session start | `6bec273` | VERIFIED |

## Identity

* **E1 resolved by owner:** `1015` and `1032` are **different people**. Never merge.
* `1032` = new employee, 11 months of evidence (337 rows).
* `1015` = resigned 03/2026, February only (28 rows), **preserved**.
* 0 shared calendar dates between them.
* Exact employment dates remain **unverified** — none invented.

## Data

* 19,345 source rows → 19,345 normalized rows. Status: present 10,168 / late 1,601 / leave 798 / absent 305 / holiday 6,473.
* 1,505 rows are `INFERRED` and each is itemised in `attendance_exceptions.csv`.
* Of 305 absences, 125 are stated by the source and 180 are inferred.

## Blockers (import only, not evidence)

F1 `employees.email` · F2 name split · F3 `employee_type` · F4 `employee_uid` policy · F5 effective dates ·
F6 names for `1013`/`1015` · F9 national-ID path · F10 `1015` employee code.

## Open conflicts (not resolved)

1. **Two identity bases.** `dataperson.csv` (phase0, with 19 excluded codes) is **not on disk**; the
   2026-10-20 owner master covers all 54 HIP codes with 0 exclusions. The 19-exclusion decision cannot be
   re-derived.
2. **24 / 25 / 26 discrepancy counts.** 26 register entries, 25 distinct person-months, 24 observed
   differences. 25-vs-24 is **not** demonstrated.

## Do not

Import into any production database. Apply migrations to a host. Enable SSO. Commit the owner workbook,
the ID-card CSV, `database/local/**`, or any HIP export. Quote a single discrepancy number as "the" count.

See `docs/memory/NEXT_STEPS.md` for the exact next actions.
