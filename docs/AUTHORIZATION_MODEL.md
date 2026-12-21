# Authorization model

SSO and password login prove identity. They do not grant data scope. Every employees, attendance, and leave read checks scope on the server. Hiding a control in the SPA is not a control.

## Identity vs authorization

Authentication (who signed in) and authorization (what they may read) are separate layers.

| Layer | Source |
|---|---|
| Password login | Verified `employees` row + password |
| Future MJU SSO | Confirmed **provider subject** via an **approved** row in `employee_identity_links` (see `docs/IDENTITY_LINK_MODEL.md`) |
| Data scope | `authorization_grants` and `employee_org_membership` |

`mju-person-enrich` is **local-only** candidate enrichment. It is not an identity provider and must never resolve callback `ac`.

After SSO is connected, the chain is: MJU subject → approved identity link → active employee → JWT role → scope grants → repository filters. A valid JWT alone does not widen scope.

## Roles

| Role | Directory (employees) | Attendance and leave |
|---|---|---|
| `EMPLOYEE` | Self only | Self only |
| `MANAGER` | Self, plus employees in org-unit codes granted to that manager | Same |
| `EXECUTIVE` | Organization-wide only when an `organization` grant exists for that person | Same |
| `ADMIN` | All employee rows | Self only, unless the person also holds an `organization` grant; then organization-wide, the same as `EXECUTIVE` (reports, HIP upload, holidays, leave review). The role alone gives nothing. |

Stored legacy values still map: `admin` → `ADMIN`, `manager` → `MANAGER`, `user` → `EMPLOYEE`. Unknown values are treated as `EMPLOYEE`.

A caller who is authenticated but outside scope receives **403** `FORBIDDEN`. A missing row inside scope is **404**.

`employee_id` in a query string does not select a different person. The path `employee_uid` is the record. If `employeeId` is present and does not match that row, the response is 403.

## What the schema actually has

`employees.department` is a string. `employees.role` is `admin`, `manager`, or `user`. There is no org-unit table, no parent unit, and no manager assignment in migrations 001–010.

Because of that, manager scope is **not** “everyone in the same department” and executive scope is **not** automatic. Migration `011_authorization_scope.sql` adds:

- `employee_org_membership(employee_uid, org_unit_code)` — an opaque code, not a department name
- `authorization_grants(employee_uid, role, scope_type, org_unit_code)` — `self`, `org_unit`, or `organization`

No unit names are seeded. A code is valid only when an evidenced import supplies it. Until a grant exists, a manager or executive sees self only.

## Enforcement

`backend/src/services/authorizationService.js` resolves the JWT `employeeUid` and role. Repositories then return rows, and the service drops anything outside the resolved set. Daily attendance for a whole date is rejected with 403 unless the caller has an organization grant or at least one org-unit grant.

The SPA may hide a control. That is UX. The review fixture refuses another person's attendance and leave with 403 and does not treat `admin` or `manager` as organization-wide access. Legacy bundle checks (`isAdmin`, `isManager`) are not security.

## Exception: leave-request approval

Leave requests (`/api/v1/leave-requests`, พนักงานส่วนงานจ้างเหมา only) are approved by the unit's **คณะกรรมการผู้อนุญาต/เห็นชอบ/ตรวจสอบ** (migration 039). The rule is deliberately **not** derived from `resolveScope` or from the account role: what decides is a *seat* on the committee of the requester's กอง (`employee_org_membership`, one of the three divisions).

| Stage | Seat | Wording of the decision |
|---|---|---|
| 1 | ผู้ตรวจสอบระดับงาน/สาขา/หลักสูตร | ตรวจสอบแล้ว / ไม่ผ่านการตรวจสอบ |
| 2 | หัวหน้าผู้ตรวจสอบระดับหน่วยงาน | ตรวจสอบแล้ว / ไม่ผ่านการตรวจสอบ |
| 3 | ผู้บังคับบัญชาระดับต้น | เห็นชอบ / ไม่เห็นชอบ |
| 4 | ผู้บังคับบัญชาระดับสูง (final) | อนุญาต / ไม่อนุญาต |

- **Who sets the committee:** only `ADMIN` (the owner), per กอง, through `PUT /api/v1/leave-requests/committees/:unitCode`; every change is audited (`leave_approval_committee_audit`). One person holds at most one seat per กอง.
- **Who may decide a request:** the person the request's committee snapshot names for the stage it is waiting at, **or an `ADMIN`** (the owner may cover any seat, e.g. an absent assignee; they sign in their own name). Account roles `MANAGER` and `EXECUTIVE` carry **no** approval power of their own here — they decide only if they hold a seat. This replaces the 2026-12-15 rule (admin both stages, manager stage 0, executive off).
- **Snapshot:** the committee is copied into `leave_request_stage` when the request is filed (name and position as they were). Changing the committee later never moves a request already in flight.
- **Skipped seats:** seats 1-3 may be empty (skipped); seat 4 is required — a กอง without it refuses new requests with `409 COMMITTEE_NOT_CONFIGURED`. A requester who holds a seat in their own กอง is left out of their own request.
- **Visibility:** the requester, an `ADMIN`, and anyone seated on that request's snapshot may open it, its form and its attachments. Nobody decides their own request.
- Requests written by migration 038 (`pending_checker` / `pending_director`) can still be read, printed and cancelled but not decided (`409 LEGACY_REQUEST`).

The server enforces all of this; the SPA only hides links.
