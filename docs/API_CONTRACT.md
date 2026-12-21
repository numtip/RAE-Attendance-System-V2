# API contract

Base path: `/api/v1`.

Legacy callers used `https://raeservice.mju.ac.th/api/...` and, in the same bundle, `/attendance/api/...`. Those prefixes are not part of V2.

## Implemented

Default `DATA_SOURCE=fixture`. The MariaDB adapter does not connect while ERROR 1932 stands.

| Method | Path | Status | Contract |
|---|---|---|---|
| GET | `/api/v1/health` | 200 | `{ success: true, data: { status: "healthy", service: "rae-attendance-v2", version }, message }` |
| GET | `/api/v1/ready` | 200 / 503 | Readiness gate. `data` is `{ status: "ready", checks: { config, database } }`. `503 CONFIG_INVALID` lists error codes only; `503 DB_UNAVAILABLE` when configured but unreachable. Never returns a host, port, credential or database name. |
| POST | `/api/v1/auth/login` | 200 / 400 / 401 / 403 | Body `email`, `password`. Success `data` has `accessToken`, `refreshToken`, `employee`. |
| POST | `/api/v1/auth/refresh` | 200 / 401 | Body `refreshToken`. The presented token is revoked on success. |
| GET | `/api/v1/auth/me` | 200 / 401 | Bearer access token. Password hash is omitted. |
| POST | `/api/v1/auth/logout` | 200 / 401 | Bearer token plus body `refreshToken`. |
| POST | `/api/v1/attendance/facescan/:employeeUid/:date` | 200 / 400 / 403 / 404 | **Promotes that day's resolved facescan scans into `attendance_events` and derives the day.** No request body. Check-in is the earliest scan of the day, check-out the latest, and a single distinct minute is an arrival with no departure. The day itself is then written by the same AR-0001 path as a manual write (upsert by employee-day + month re-derivation), with `source_system='FACESCAN'` and the event count as provenance. `404 NO_FACESCAN_EVENTS` when no resolved scan exists — a day with no scan is never stored and never `absent`. Out-of-scope callers get `403` **before** any event is created. |
| POST | `/api/v1/attendance/daily/:employeeUid/:date` | 200 / 400 / 403 / 404 | **First writer for `daily_attendance`.** Body `{ checkIn?, checkOut?, leave?, leaveType?, note?, source? }`; at least one of `checkIn`/`checkOut`/`leave:true` is required and `source` may only be `MANUAL_CORRECTION`. The day is evaluated with the approved AR-0001 engine, upserted by (employeeUid, date), and the employee-month is re-derived into `monthly_summary`. A day with no scan is `pending`/`no_data` (never `absent`); a year with no approved rule set is `pending`/`pending_policy` with a null rule version rather than a guess. Requires data scope covering the employee: an EMPLOYEE cannot write their own record (403), and a manager can write only inside their org units. |
| GET | `/api/v1/employees` | 200 / 401 | Authenticated list. |
| GET | `/api/v1/employees/:employeeUid` | 200 / 404 | Profile without `passwordHash`. |
| GET | `/api/v1/employees/:employeeUid/attendance` | 200 / 403 / 404 | Own records, or any records for admin/manager. |
| GET | `/api/v1/attendance/me/:date` | 200 / 400 | **The caller's own day.** The subject comes from the session and no parameter can override it, so a staff member can always read their own attendance while `/daily` stays organisation-only. Empty list when nothing is recorded. |
| GET | `/api/v1/attendance/daily/:date` | 200 / 403 | Admin or manager. |
| GET | `/api/v1/attendance/monthly/:employeeUid/:year/:month` | 200 / 403 / 404 | Own summary, or any summary for admin/manager. |
| GET | `/api/v1/leave` | 200 / 400 / 403 | Own rows unless `employeeUid` is allowed; optional `year`. Rows come from `employee_leave_record` (HIP and manual, real approval `status`: `approved` / `unverified` / `needs_review` / `rejected`, with `statusLabel`, `source`, `dayFraction`) plus older `employee_leave` rows not already covered by a record. |
| GET | `/api/v1/leave/balance/:employeeUid` | 200 / 403 / 404 | Query `year`. One row per personal/sick/vacation (plus any other entitled type). `totalDays` = verified entitlement (`leave_balance.total_days`), `usedDays` = approved days only, counted once per calendar day; `remainingDays` = total − used. No entitlement (or untracked deductions) => `totalDays`/`remainingDays` are `null` with `available:false`, never 0. |
| GET | `/api/v1/leave/history/:employeeUid` | 200 / 403 / 404 | All years, same row shape as `/leave`. |
| POST | `/api/v1/leave-requests` | 201 / 400 / 401 / 403 / 409 | **Only employees of type `contract` (พนักงานส่วนงานจ้างเหมา)**; others get `403 LEAVE_REQUEST_NOT_ELIGIBLE` (university and department staff use the MJU ERP). Files a request **for the caller**. Body: `leaveType` (`personal`/`sick`/`vacation`), `startDate`, `endDate`, optional `dayPart` (`FULL`/`AM`/`PM`; half day = one date), optional `reason` (≤ 200 chars), **`contactAddress`** (≤ 200), **`contactPhone`**, **`signature`** (PNG data URL, ≤ 150 KB, ≤ 1200×600), optional `attachments[]` (`{ fileName, contentType: application/pdf\|image/jpeg\|image/png, dataBase64 }`, ≤ 3 files, ≤ 2 MB each, verified by magic bytes). This route alone accepts a 9 MB JSON body. `days` counts working days only (weekends and approved holidays excluded). `409 LEAVE_OVERLAP` if the days clash with an active request or an existing leave record. Needs a committee for the requester's กอง: `409 COMMITTEE_NOT_CONFIGURED` when the กอง has no ผู้บังคับบัญชาระดับสูง (or the requester belongs to no / several กอง). Snapshots the committee and starts at `pending`, `currentStage` = the first seat that has a person. Migrations 038, 039. |
| GET | `/api/v1/leave-requests/mine` | 200 / 401 | The caller's own requests, newest first, with decisions and attachment metadata (never bytes or signatures). |
| GET | `/api/v1/leave-requests/inbox` | 200 / 400 / 401 | Requests the caller may decide **right now**. Requests waiting at a seat the caller holds (an `ADMIN` sees every seat). Optional `stage` `1`-`4` (`400` otherwise); `counts` is per stage. Each row has `stage`, `stages[]` (the committee with decisions) and `currentStage`. Own requests never appear. See `docs/AUTHORIZATION_MODEL.md`. |
| POST | `/api/v1/leave-requests/:requestUid/decision` | 200 / 400 / 403 / 404 / 409 | Body `action` `approve`/`reject`, **`signature`** (required, same PNG rules), optional `note` (≤ 200). The decider's name and position are captured at signing. Only the seat the request is waiting at (or an `ADMIN`) may decide (`403` otherwise). Approve moves to the next seat that has a person; reject at any seat -> `rejected`. Approve at the last seat -> `approved` and writes approved `employee_leave_record` rows (`source_system='leave_request'`) in the same transaction, then re-reads each attendance day; reject -> `rejected`. `409 REQUEST_NOT_PENDING` if it was decided meanwhile; `409 LEGACY_REQUEST` for a request filed before migration 039. |
| POST | `/api/v1/leave-requests/:requestUid/cancel` | 200 / 404 / 409 | Owner only, only while pending (at any seat). An approved request cannot be cancelled here. |
| GET | `/api/v1/leave-requests/committee` | 200 / 401 | The caller's own กอง committee as the table "ตอนที่ 4 คณะกรรมการผู้อนุญาต/เห็นชอบ/ตรวจสอบ": `rows[]` (`stage`, `roleLabel`, `name`, `position`, `format` = `โครงสร้าง`), `ready`/`problem`, plus `admin` and the caller's `seats[]` (the menu uses them). |
| GET | `/api/v1/leave-requests/committees` | 200 / 401 / 403 | **ADMIN only.** Every กอง with its four seats, the roles, and the people who can be picked (`candidates[]`). |
| PUT | `/api/v1/leave-requests/committees/:unitCode` | 200 / 400 / 401 / 403 | **ADMIN only.** Body `{ assignments: { <roleCode>: <employeeUid> \| null } }`; omitted seats stay, `null` clears. `400` for an unknown กอง/role, an inactive or unknown person, or one person in two seats of a กอง. Audited. Applies to requests filed afterwards. |
| GET | `/api/v1/leave-requests/:requestUid/form` | 200 / 403 / 404 | The printed form as `application/pdf` (one A4 page, plus a second page "ตอนที่ 4" listing the committee with each seat's result and signature): แบบใบลาป่วย ลากิจส่วนตัว ลาคลอดบุตร, or แบบใบลาพักผ่อน for vacation, with the signatures captured so far and the fiscal-year statistics. Owner, or anyone who can act on the request. |
| GET | `/api/v1/leave-requests/:requestUid/attachments/:attachmentUid` | 200 / 403 / 404 | The attachment bytes (`Content-Disposition: attachment`, `nosniff`). Same access as the form. |

**Who may decide** (owner decisions, 2026-12-15): an **ADMIN** may act at both stages (this is an explicit exception to the admin-has-no-data-scope rule in `AUTHORIZATION_MODEL.md`); a **MANAGER** whose org-unit scope covers the requester may act at stage 0. **EXECUTIVE approval is built but switched off** (`executiveApproval` option of `createLeaveRequestService`); when it is turned on an executive with an organization grant may act at both stages, and must be a different person at stage 1 than at stage 0. Nobody decides their own request.

| GET | `/api/v1/auth/sso/login` | 302 / 403 / 429 / 503 | Starts an MJU SSO login (`SSO_PROVIDER=portal` reuses `@mju/sso-integration` `1.0.0-rc.6`), sets a single-use `HttpOnly; SameSite=Lax` browser attempt cookie (`rae_sso_bind`), and redirects to `signin.aspx?cid=<clientId>`. Default deploy: **403** `SSO_DISABLED`. |
| GET | `/api/v1/auth/sso/callback` | 302 / 4xx / 5xx | MJU SSO callback (`GET` only; other methods return `405` `Allow: GET`). Burns the browser attempt cookie, validates and replay-claims `ac`, exchanges `ac` server-to-server (`POST token.aspx`), derives the application-scoped HMAC `subjectKey` for `citizenID` (`C-08`/`C-14`), resolves **only** an approved `employee_identity_links` row for an active employee, mints rotated HS256 JWT + refresh tokens, sets a 45-second `HttpOnly` handoff binding cookie, and redirects to `${APP_URL}/auth/sso/complete?sso=success&code=<one-shot>`. Never places a token, `ac`, or national ID in a URL. |
| POST | `/api/v1/auth/sso/exchange` | 200 / 400 / 401 / 403 / 503 | Redeems the single-use 45-second handoff `code` (bound to the `rae_sso_handoff` cookie) and returns `{ accessToken, refreshToken, employee }`. Closed until SSO gates pass. |
| GET | `/api/v1/auth/sso/me` | 200 / 401 / 403 / 503 | Bearer access token (same envelope as `/auth/me`). Closed until SSO gates pass. |
| POST | `/api/v1/auth/sso/logout` | 200 / 401 / 403 / 503 | Bearer token plus body `refreshToken`. Revokes both the presented access token (`jti`) and refresh token before returning validated `{ revoked: true, signoutUrl?, afterSignoutUrl? }`. |
| GET | `/api/v1/auth/sso/signout` | 302 / 403 / 503 | Public, idempotent redirect to `signout.aspx?cid=<clientId>` to end the MJU IdP session when the local session is already gone. Closed while SSO is disabled. |

## Previously reserved

These routes existed as `501` placeholders in the bootstrap and are now the implemented set above, except SSO which stays closed.

Failures use `{ success: false, error: { code, message } }`.

| Method | Path | Legacy evidence | Notes |
|---|---|---|---|
| POST | `/api/v1/auth/login` | `POST /api/auth/login` with `email`, `password` | Donor validator requires email and password of at least 6 characters. Success body carries `accessToken`, `refreshToken`, and `employee` under `data`. |
| POST | `/api/v1/auth/refresh` | `POST /api/auth/refresh` with `refreshToken` | Interceptor expects `data.accessToken` and `data.refreshToken`. |
| GET | `/api/v1/auth/me` | `GET /api/auth/me` | Bearer access token. |
| GET | `/api/v1/auth/sso/login` | Donor `GET /api/auth/sso/login`. Bundle navigates to `/attendance/api/auth/sso/login`. | V2 uses only the `/api/v1` path. |
| GET | `/api/v1/auth/sso/callback` | Donor callback route | Query contract with MJU is still to be confirmed during implementation. |
| GET | `/api/v1/auth/sso/me` | Bundle calls `/attendance/api/auth/sso/me` and expects `data.success` and `data.data` | |
| POST | `/api/v1/auth/sso/logout` | Bundle posts to `/attendance/api/auth/sso/logout` | |
| GET | `/api/v1/employees` | `GET /api/employees` | |
| GET | `/api/v1/employees/:employeeUid` | `GET /api/employees/:id` | Donor parameter name is `employeeUid`. |
| GET | `/api/v1/attendance/daily/:date` | `GET /api/attendance/daily/:date` | The bundle also calls `/attendance/api/attendance/daily/:date`. V2 serves one path. |
| GET | `/api/v1/attendance/monthly/:employeeUid/:year/:month` | `GET /api/attendance/monthly/:uid/:year/:month` | |
| GET | `/api/v1/leave` | `GET /api/leave` | Not mounted in the donor image. |
| GET | `/api/v1/leave/balance/:employeeUid` | `GET /api/leave/balance/:id` | |
| GET | `/api/v1/leave/history/:employeeUid` | `GET /api/leave/history/:id` | |

## Personal report (Release 1)

Added by PR #50. Both routes are authenticated, read-only, and scoped to the caller's own record: a different `employeeUid`, or any `employeeId`, query parameter returns `403 FORBIDDEN`.

| Method | Path | Status | Contract |
|---|---|---|---|
| GET | `/api/v1/reports/personal` | 200 / 400 / 401 / 403 / 404 | Query `year` (2000–2100) and `month` (1–12), both required. Returns `data` with `employeeUid`, `employeeId`, `employeeName`, `department`, `position`, `year`, `month`, `buddhistYear`, `periodStart`, `periodEnd`, `periodLabel`, `empty`, `hasMonthlySummary`, `present`, `late`, `absent`, `leaveDaysOnSummary`, `workDays`, `lateMinutes`, `scans[]`, `leaveRows[]`, `remainingLeaveDays`, `source`, `exclusions`. An invalid or missing period returns `400 VALIDATION_ERROR`. |
| GET | `/api/v1/reports/personal/export` | 200 / 400 / 401 / 403 | Query `year`, `month`, and `format` (`pdf` or `xlsx`; anything else returns `400 EXPORT_INVALID_FORMAT`). Returns a binary download with `Content-Type` `application/pdf` or the XLSX media type and `Cache-Control: no-store` — **not** the JSON envelope. |

These two paths are deliberately absent from the `## Implemented` table above, because `scripts/contract-smoke.mjs` materializes table paths without query parameters and asserts a JSON envelope: the personal report requires `year`/`month`, and the export returns binary. Covering them needs a matching change to that script (follow-up, not done here).

## Explicitly out of Release 1

Dashboard summary, admin leave remap/sync, files, CSV import, and facescan-daily import routes. They were called by the production bundle and are recorded in `LEGACY_COMPONENT_ASSESSMENT.md`. They are not registered in this bootstrap, so they return `404`.

## People management (owner only)

`POST /api/v1/employees` adds a person (`employeeId`, `firstNameTh`, `lastNameTh`, `email`, `department`, `employeeType`; optional `titleTh`, `position`). The person is `active`, role `user`, with a new UUIDv4 `employee_uid`; nothing is matched or merged with anyone else. `PATCH /api/v1/employees/:employeeUid` edits `employeeId`, `titleTh`, `firstNameTh`, `lastNameTh`, `email`, `department`, `position` only (never role, status or type). Both are `ADMIN` only (403 otherwise), answer 409 `EMPLOYEE_DUPLICATE` for a code or email already in use, and write one `employee_admin_audit` row (migration 040) with the fields that changed. They need MariaDB (503 on fixture data). A new person cannot sign in until an SSO identity link is approved for them. Changing `employeeId` matters to the personnel import, which matches rows by that code.

`PATCH /employees/:employeeUid` also accepts `role`: `user` or `executive` only, never your own, and never for an `admin` or `manager` (409 `EMPLOYEE_ROLE_PROTECTED`). Setting `executive` also adds the `organization` grant once, in the same transaction. The e-mail of a person with an approved SSO link cannot be changed (409 `EMPLOYEE_EMAIL_LINKED`; the link keeps the e-mail it was approved with and login refuses a mismatch). Every role change, from this screen or from `employees:import-profile --confirm`, writes an `employee_admin_audit` row with the actor.

`PATCH /employees/:employeeUid` also accepts `attendanceExempt` (boolean, migration 041, default `false`), audited like the other fields. An exempt person is left out of the rows and totals of the organization report (page and exports), the division dashboard and the attendance analysis. They can still open their own record and an executive can still open them by `employeeUid`. Leave reports, stored attendance rows and sign-in are not affected. Employee objects carry `attendanceExempt`.

`PATCH /employees/:employeeUid` also accepts `endDate` (migration 042): the last day of employment as `YYYY-MM-DD`, not in the future, or `null`. Setting it makes the person `resigned`, revokes their refresh tokens and writes one audit row; clearing it makes them `active` again. It is refused for your own account (400), for an `admin` or `manager` (409 `EMPLOYEE_ROLE_PROTECTED`) and for someone who still holds an approval seat (409 `EMPLOYEE_HOLDS_SEAT`). The person stays in the organization report, the division dashboard, the attendance analysis and the monthly leave summary for every period that starts on or before that day, and the analysis expects no workdays after it. The fiscal-year entitlement overview still lists current staff only. `employees:import-profile` never reopens such an account.
