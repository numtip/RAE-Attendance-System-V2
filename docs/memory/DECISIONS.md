# DECISIONS — append-only log

**Purpose:** one place for decisions that must not be silently re-litigated by a later agent.
**Rule:** append dated entries. Never rewrite or delete an earlier verdict. If a decision is reversed, add
a new entry that names the one it supersedes.

> **History note.** This file did not exist on `origin/main` before 2026-10-20. The pre-2026-10-20 decision
> table (`D-A` … `D-H`) lives in `docs/memory/DECISIONS.md` **on the incident checkout
> `docs/r5-decision-review-20261019`**, which is preserved WIP and is not the restart branch. Those entries
> are summarised in §0 below for continuity only; the authoritative text remains on that branch.

---

## 0. Carried forward from earlier sessions (summary, not authoritative)

| ID | Decision | Note |
|---|---|---|
| D-E | Attendance rule values approved 2026-10-16: work 08:30–16:30, late after 08:30, early before 16:30, Mon–Fri, 2026 calendar year. | `AR-0001` approved; `AR-0002` (2027) stays pending. The approver is a session label, not a named person. |
| D-F | Jev (Agent Core) is consulted once at the start of every session. | Enforced by `.cursor/rules/agent-core-jev.mdc`. |
| D-G | The Jev consult is **advisory only**; on failure, report and continue. One call per session. | Must never block work. |
| D-H | 2026-10-19: Option A — ship the security slice to `origin/main` rather than the incident branch. | PR #49 squash-merged as `398fcd9`. |

---

## 2026-10-20

### D-2026-10-20-01 — `1015` and `1032` are distinct people (E1)

**Decision:** `1032` and `1015` are **different natural persons**. Their identities and their attendance
must never be merged.

* `1032` — new employee, evidence in **11 of 12** FY2569 exports.
* `1015` — resigned March 2026; **February 2026 attendance must be preserved**.

**Grade:** `OWNER_CONFIRMED`. **Status:** settled — do not re-open.
**Why this needed a decision:** February's export contains `1015` and omits `1032` (a 1-for-1 swap with an
identical department). The exports alone cannot distinguish "legacy code for the same person" from "two
people". The owner resolved it; the evidence (§1 of `docs/reports/EOD_2026-10-20.md`) is consistent with the
decision but could not have produced it.

### D-2026-10-20-02 — FY2569 attendance data approved for use

**Decision:** the FY2569 attendance data is approved for use.
**Grade:** `OWNER_CONFIRMED`. Approved for **dataset and rehearsal** use — this is **not** approval to
import into production. See D-2026-10-20-04.

### D-2026-10-20-03 — Employment dates stay unverified; nothing is invented

**Decision:** exact employment start/end dates remain unverified, and no date is to be inferred to satisfy
a `NOT NULL` or to populate `employee_assignment`.
**Grade:** `OWNER_CONFIRMED`.

### D-2026-10-20-04 — Attendance evidence is complete; the employee schema is the only remaining gate

**Decision:** no further evidence work is required for FY2569 attendance (12/12 exports hash-attested,
19,345 rows reconciled, 0 unexplained loss). The import gate is **exclusively** the employee schema.
**Grade:** `VERIFIED`.
**Supersedes:** any implication in the earlier 2026-10-20 reports that primary exports were missing — that
was withdrawn the same day (10/12 present, then 12/12 once authorized).

### D-2026-10-20-05 — Rehearsal stays on a disposable database; no MariaDB assumption

**Decision:** the import rehearsal runs only against a **disposable** database, and every SQLite→MariaDB
translation is disclosed. No foreign key may be added to `daily_attendance` to make a test pass, because
`004_daily_attendance.sql` declares none.
**Grade:** `VERIFIED` (the harness proves an orphan insert is accepted, matching the migration).
**Open:** F7 — the harness must still be re-run on a real disposable MariaDB.

### D-2026-10-20-06 — The derived event stream is not evidence of employment

**Decision:** employment coverage is measured from the **union of all monthly exports**, never from
`events.csv` (late/early only).
**Grade:** `VERIFIED`.
**Why:** using the derived stream produced three wrong conclusions this session (see
`docs/memory/SESSION_2026-10-20.md` §5). This entry exists to stop the next agent repeating it.

### D-2026-10-20-07 — "2 SSO UUID placeholder records" is not a real finding

**Decision:** no artefact on this machine contains two SSO UUID placeholder records. The claim is
**withdrawn from scope** unless someone produces the source.
**Grade:** `UNVERIFIABLE`. **Not** a blocker. No UUID→person mapping was ever attempted.

### D-2026-10-20-08 — Discrepancy counts must always be quoted with their definition

**Decision:** never quote a single "discrepancy count". Three different measurements exist:
**26** register entries, **25** distinct person-months, **24** observed differences in `monthly_summary.csv`.
**Grade:** `VERIFIED` for 26 and 25; **25-vs-24 is NOT demonstrated**.
**Status:** open. Recorded here so the numbers are not silently collapsed.

### D-2026-10-20-09 — Two identity bases must not be conflated

**Decision:** the 2026-10-19 phase0 import used `dataperson.csv` as its identity master and excluded 19
non-master HIP codes. The 2026-10-20 owner workbook covers **all 54** HIP codes with **0** foreign codes.
`dataperson.csv` is **no longer on disk**, so the two cannot be reconciled mechanically.
**Grade:** `UNVERIFIABLE` (mapping), `VERIFIED` (both code sets).
**Status:** open — the 19-code exclusion is neither confirmed nor revoked. Owner decision required.

---

## 2026-10-21

### D-2026-10-21-01 — F4 employee identity policy is approved

**Decision:** `employee_uid` is a **UUIDv4** allocated **once** for a verified new person, **reused verbatim** on
re-import, **never derived** from a HIP/facescan code, national ID, RAE employee code, email or name. Identity is
decided by `employee_identifier` **ownership only**; a name or an email may corroborate or warn but can never
match. Ambiguous ownership, cross-identifier disagreement and duplicate candidates are `CONFLICT`; a candidate
with no identifier is `QUARANTINE`. Nothing is merged automatically. Absence from a personnel export removes
nobody and no history.
**Grade:** `OWNER_CONFIRMED` (2026-10-21).
**Implementation:** `backend/src/domain/employeeUidAllocation.js`, `docs/adr/ADR-012-employee-uid-allocation-policy.md`.
**Not approved by this entry:** any import, migration, deploy, SSO activation or production change. No
`employee_uid` has been allocated for any real person.
**Supersedes:** nothing.
**Open:**
* **R-F4a** — the schema does not constrain `employee_uid` to a UUID. A `CHECK` is proposed in
  `docs/proposals/027_employee_uid_uuid_v4.md` (up, down and a read-only preflight, deliberately not `.sql`) with
  a read-only preflight; **not applied and not engine-verified**.
* **N1** — 5 master codes (`1013`, `1015`, `1032`, `2019`, `3009`) are absent from the owner-approved 49-person
  roster while all 5 hold FY2569 attendance evidence and 3 are `active`. Evidence indicates the roster is a
  **subset** of the population, not a replacement; the population scope needs an owner decision. No record was
  removed or merged. See `docs/EMPLOYEE_MASTER_F4_IDENTITY_POLICY.md` §4.
* **N2/F2** — the roster's `name`/`c_name` columns behave as given/family name 48/49 with zero counter-examples,
  but the source documents nothing and one family name differs at code `2017`. Needs owner confirmation.

### D-2026-10-21-02 — The roster is authoritative for its 49 records; the import is additive over all 54

**Decision (owner direction, recorded 2026-10-21):** `database/roster_rae2027.csv` (49 people) is the
**authoritative source for the records it contains**. The import is **additive**: it must preserve all **54**
historical identities and their FY2569 attendance. **Absence from the roster is not evidence of resignation** and
must never remove, merge or re-point a person. This is O-1/O-2 and it supersedes the open framing in
`D-2026-10-20-09` for the *shape* of the import only (the 19-code `dataperson.csv` exclusion remains unresolved).
**Grade:** `OWNER_CONFIRMED` (direction), implementation still gated by O-6…O-9 and F5/F6/F9/F10.
**Settles:** the import shape and the disposition of the 5 non-roster identities (preserve, never delete).
**Does not settle:** any per-row gate — 0 of 54 rows are import-ready.

### D-2026-10-21-03 — O-3 is answered: the "code-less" workbook row IS HIP code 1015

**Finding:** the premise that workbook row 11 has no code was an artefact of the `normalized_employee_master.csv`
projection, which omits the `report_code` column. The integration source
(`employee_master_integration.csv`) reports `report_code = 1015` for that row at index 9, all 54 rows carry
`report_code`, and the row has no *employee* code (a different column).
**Grade:** `VERIFIED` (primary source + 54/54 coverage + 28 February-only attendance rows on a device no other
employee uses).
**Corrects:** the N1/F10 note that treated this row as unreachable. **Does not close F10** — `1015` still has no
`employee_code`; the open question is whether the HIP code may serve as `employee_id` or a code must be supplied.
* **O-4** (name semantics) stays `CORROBORATED-ONLY`: three artefacts, zero counter-examples, nothing documented.
  Not encoded.
* **O-5** (spelling for code `2017`) is a single-character substitution between **non-homophone** consonants; not
  determinable from local artefacts, and no automatic choice is permitted.

### D-2026-10-21-05 — PROPOSED: migrations 015–024 must reach `main` before any import

**Status:** `PROPOSED` — PR #61, **unmerged, not approved**. Not an approved decision.

**Finding (verified):** `main` ships migrations `001–014 + 025–026` only, so six tables the import path needs do
not exist there: `employee_assignment`, `attendance_events`, `employee_identifier_access_audit`,
`attendance_rule_version`, `attendance_holiday`, `attendance_schedule`.
**Grade:** `VERIFIED` — main's 16 migrations applied to MariaDB 10.6.23 produce 16 tables, none of those six; the
25-file union applied 26/26 with 31 assertions passing.
**Proposal:** restore the nine files **verbatim** as git blobs (never squashed, renamed or retyped), because the
ledger keys on the filename with no checksum and a new name would double-apply.
**Not decided:** the fate of `015_facescan`'s destructive `DROP` (owner question `M1`), or approval to apply
anything to a host.

### D-2026-10-21-06 — PROPOSED: a national ID is stored and matched only as a versioned HMAC digest

**Status:** `PROPOSED` — PR #60, **unmerged, not approved**. This entry records a design proposal and its
evidence; it does not record an owner decision.

**Proposal:** for `id_type='national_id'`, `id_value` holds **only** a lowercase 64-hex HMAC-SHA-256 digest, with
`lookup_key_version` recording which key produced it. A plain SHA-256 is not acceptable — a Thai national ID's
12-digit body plus checksum is enumerable, so an unkeyed digest is reversible. Raw values are never persisted,
logged or returned; responses carry a mask. With no key configured the feature is **unavailable** (503) rather
than unsafe.
**Grade:** `VERIFIED` (of the implementation, not of the decision) — 24 contract cases, 14 service cases, 13/13 on
the 015 schema, 4/4 on main's schema; the stored value is proven **not** `sha256(id)`.

**Why the rotation path needed a control, not a comment.** The same national ID under two key versions produces
two different digests, and `UNIQUE (id_type, id_value)` compares digests, so the database cannot see that they are
one person. Migration `015_employee_identifier_secure_lookup` says so in its own header and delegates the check to
the application. It was reproduced on real MariaDB — **two rows, two employees claiming one national ID** — and
then fixed with a cross-version probe in `linkIdentifier` that returns 409. That is the fix this entry relies on.

**Explicitly not approved, and left unimplemented:** storing raw national IDs anywhere. Schema table
`employee_identifier_secret` exists (migration 015) and is stated by that migration as disabled-by-default; the
code **never writes it**, and nothing in PR #60 introduces a path that could. Any future proposal to use it needs
its own approval; the table is not a licence to store a raw value.

### D-2026-10-21-07 — Rollbacks are not safe to retry, and the ledger does not follow them

**Status:** `VERIFIED` finding. Fixing it is a separate, unapproved change.

**Finding:** a rollback is not complete until its ledger row is removed, and most down scripts do not do that.
Three defects, all reproduced on MariaDB 10.6.23:
* **R1** — `025`/`026`/`017`/`020–024` down scripts leave their ledger row, so a re-run prints `skip` while the
  tables are gone.
* **R2** — `026_refresh_token_family.down.sql` is not idempotent (`ERROR 1091` on a second run).
* **R3** — `015_facescan_hip_ingestion` and `016_attendance_events` have **no rollback at all**.
**Consequence:** nothing may be rolled back on a host on the assumption that a re-run recovers the objects. None
of R1–R3 is addressed by PR #58–#61.

### D-2026-10-21-08 — OPEN P0: a national ID is still in public `origin/main`, and the earlier redaction never landed there

**Status:** `OPEN` — incident **not resolved**. Do not describe it as contained-in-history or remediated.

**Grade:** `VERIFIED` — scanning `origin/main` finds **2** distinct checksum-valid 13-digit literals in **1** file
(`backend/tests/employeeIdentity.test.js`, masks `****5351`, `****0000`), reachable from **29** `origin/*` refs,
first publicly introduced by `3244553` (2026-10-02, PR #32).

**Corrects a standing claim:** `docs/memory/PROJECT_STATE.md` records the file-level redaction (R2) as complete.
Commits `04ff9d0` and `850e3fc` (2026-10-16) are **not ancestors of `origin/main`**, so for `main` that claim is
**wrong**.

**Containment:** PR #60 removes both values from the source and adds `nationalIdFixtureHygiene.test.js`, which
fails the build on any checksum-valid literal in four encodings. **History is untouched.**

**Blocked on the owner:** `S1` (rewrite vs accept-and-contain), `S2` (merge #60), `S3` (PDPA assessment owner).

**Trap to keep:** the introduction commit on `main` is `3244553`, **not** `83aaa53`; a rewrite keyed on the latter
leaves the value public while appearing to succeed.

### D-2026-10-21-04 — Derived `employee_uid` is removed from every tooling path (C2)

**Decision:** no tooling path may derive an `employee_uid` from a person code, national ID, email or name. The UID
is an **input** supplied by the identity allocator; an import that lacks one **fails closed**. Three derivation
sites are removed or constrained:

* `scripts/data-onboarding/lib.mjs` — `stableEmployeeUid(employeeId)` (sha256 of the employee code, reshaped into a
  v4-shaped UUID) and its use as a fallback in `transformSource`. The importer now requires `employee_uid` and
  reports `EMPLOYEE_UID_REQUIRED` / `INVALID_UUID`.
* `backend/scripts/fy2569-local-import.mjs` — `uidFor(code)` (sha256 of `fy2569:<code>`) replaced with a fresh
  `randomUUID()` per person; the in-memory map keeps a single run consistent.
* `scripts/data-recovery/rehearse_fy2569_import.py` — `uuid5` remains, explicitly labelled rehearsal-only and
  never a source of production identity.

**Grade:** `VERIFIED` — the defect was reproduced: the derived value passes both the F4 v4 regex and proposal
`027`'s CHECK pattern, is deterministic, and is reproducible from a public employee code.
**Why a schema constraint was insufficient:** the derived value was forged to look compliant (hard-coded version
nibble `4` and variant `a`, two hash characters dropped), so `027` would have accepted it. Only a code change
closes this.
**Docs corrected:** `docs/DATA_MAPPING.md`, `docs/PRODUCTION_DATA_ONBOARDING_PLAN.md`, ADR-012 §1.
**Not approved by this entry:** any import, migration, deploy or SSO activation. No UID has been allocated for any
real person.
**Open:** whether a live database already holds derived values from a prior run — `UNKNOWN`, and settling it needs
a read-only query against a real host.

## 2026-10-29

### D-2026-10-29-01 — The identity-subject prohibition lives in the domain, and the source list is closed

**Decision:** `rejectionCodeForProviderSubject` is defined once in `backend/src/domain/identityLink.js` and
called by **every** path that creates an identity link; the SSO adapter imports the same predicates instead of
keeping private copies. `IDENTITY_LINK_SOURCES` is a **frozen allowlist** and an unknown `source` is refused at
creation (`400 IDENTITY_SOURCE_UNKNOWN`). Validation is **strict** (exact match, no trimming); guard application
is **lenient** (trims) — the asymmetry is deliberate, so a legacy row written as `'mju_person_enrich '` is still
machine evidence and still cannot be approved.
**Why:** the rule used to live only in the SSO adapter, so the link layer itself accepted an e-mail-shaped subject
and the callback `ac` — safe by accident, because the adapter happened to run first. Separately, a caller could
**invent** a source string and escape the ambiguity guard entirely, because that guard is scoped to known
enrichment sources. Neither was cosmetic.
**Grade:** `VERIFIED` — `rejectionCodeForProviderSubject` existed nowhere on `main` before this entry; the guard,
the closed list and the 32 new tests are on the branch that carries it.
**Implementation:** `backend/src/domain/identityLink.js`, `backend/src/services/identityResolutionService.js`,
`backend/src/services/sso/mjuSubjectAdapter.js`, `backend/tests/identityLinkHardening.test.js`,
`backend/tests/identityLinkSourcePolicy.test.js`, `docs/IDENTITY_MAPPING_CONTRACT.md` (F1/F2).
**Not approved by this entry:** merge, deploy, any identity import, any real national-ID processing.
**Open:** **ID-6b / S-02** — the SSO approval path requires a *declared* matched national-ID lookup
(`403 IDENTITY_EVIDENCE_REQUIRED`), but the declaration is not re-verifiable in the link layer and is not stored.
That is a **contract check, not a proof**, and the durable fix needs an evidence column, i.e. a migration.

### D-2026-10-29-02 — A control that reads a column must be written as an allowlist and be proven on MariaDB

**Decision:** `enrichmentBlocksApproval` refuses an **absent, empty, whitespace or unrecognised** enrichment
outcome and accepts only `ALLOWED_ENRICHMENT_OUTCOMES` (today: `found`). The three guards are named separately in
the code (MISSING / UNKNOWN / CONTRADICTION) so a reader can see which kind of absence is refused.
**Why:** the guard used to be a blocklist. Two holes followed — a new tool status would be approvable by default,
and, far worse, an **absent** outcome meant "nothing to block". `employee_identity_links` has never had an
`enrichment_outcome` column and the MariaDB twin hardcodes `enrichmentOutcome: null`, so on MariaDB the guard
**never fired for any row** while every fixture test passed. An allowlist denies by construction.
**Grade:** `VERIFIED` — the absence of the column was confirmed across the migrations, and the behaviour was
reproduced on a real MariaDB 11.4 by the tests added with this decision.
**Consequence, stated rather than hidden:** until the column exists (migration `025`, still a proposal) **no
enrichment-source link can be approved on MariaDB at all**. That is the intended posture; the alternative is
approving on evidence the system cannot read. Non-enrichment flows are untouched, and the drift itself is pinned
by a test that fails the moment the column appears.
**Lesson recorded:** a mutation test alone cannot establish that a guard works — it killed the guard on the
fixture twin while the control was inert on MariaDB. A control that reads a column must be adversarially tested
against the repository that owns that column.
**Implementation:** `backend/src/domain/identityLink.js`, `backend/tests/identityLinkEnrichmentGuard.test.js`,
`backend/tests/identityLinkEnrichment.mariadb.test.js`, `docs/IDENTITY_MAPPING_CONTRACT.md` F3/F4.
**Not approved by this entry:** merge, deploy, migration `025`, any enrichment of real people.

---

## 2026-11-18

### D-2026-11-18-01 — `1032`, `2019`, `3009` are current employees; the working system proceeds without them

**Decision:** `1032`, `2019` and `3009` are **active employees**. The current workforce is **52**: 49 onboarded
(roster, HIP `facescan_id` and approved MJU SSO link) plus these 3 pending onboarding. `1013` and `1015` are
**former employees**. Owner direction the same day: attendance goes live for the 49, and the 3 pending people
must not block it.
**Why:** each of the 3 has 11–12 months of FY2569 HIP evidence and an `active` workbook status
(`docs/EMPLOYEE_MASTER_F4_IDENTITY_POLICY.md` §4), but none of them is in the 49-row roster, which is
authoritative only for the records it contains (D-2026-10-21-02).
**Consequences:**
- Their HIP scans are imported as `unmapped` and stay quarantined. No `employee_uid`, `facescan_id` or SSO
  link is created or inferred from a HIP code, a device name, an email or a raw citizen ID.
- Onboarding needs HR-sourced first and last name, email and employee type (the bundle validator requires
  them), followed by a 3-row bundle. The 49-row bundle must **never** be re-applied, because `apply-import`
  is an upsert.
- SSO for these 3 needs an HMAC subject from ID-card evidence and attributable owner approval. `1032` has no
  2027 ID card.
- `1013` and `1015` keep their historical scans as `unmapped` and never get an SSO identity.

**Grade:** `OWNER_DECISION`. Evidence of active status is `VERIFIED` against the documents above; the HR
details are **not** on the VPS.
**Not approved by this entry:** writing any of the 3 employee records, any identity link, or any SSO approval.


## 2026-11-19

Owner decisions given today. Grades: `OWNER_DECISION`. None of them is a source of employee personal data.

### D-2026-11-19-01 — Real-user UAT with two accounts is sufficient; Release 1 is accepted
**Decision:** `OWNER_UAT_ACCEPTED` and `RELEASE1_PRODUCTION_ACCEPTED`. Testing all 52 employees is not required.

### D-2026-11-19-02 — Official display name
**Decision:** the organization is displayed as `สำนักวิจัยและส่งเสริมวิชาการการเกษตร` (institution `มหาวิทยาลัยแม่โจ้` kept), held in one central constant. It is the organization identity, **not** an employee's department/org-unit, and historical department records are not overwritten.

### D-2026-11-19-03 — Employees are not classified as absent
**Decision:** no screen, dashboard, PDF or XLSX shows an absence KPI, column or "not calculated" note. API compatibility is kept (`absent: null`); the rule engine is unchanged; missing scans are not turned into present days. Supersedes the 2026-11-19 morning wording ("absence shown as ยังไม่คำนวณ").

### D-2026-11-19-04 — Three divisions and their membership
**Decision:** the divisions are `กองบริหารงานสำนักวิจัยฯ`, `กองบริหารงานวิจัย` (HIP spelling; the request wrote `กองบริหารวิจัย`) and `กองบริหารงานบริการวิชาการ`. The owner approved importing the 52 memberships (15 / 17 / 20) validated from the HIP roster; 0 ambiguous, 0 unassigned. Membership is the current assignment (the table has no effective dates).

### D-2026-11-19-05 — Leave is recovered from HIP remarks as *recorded*, not approved
**Decision:** `กิจ`→personal, `ป่วย`→sick, `พักผ่อน`→vacation. Leave remark + check-in only → candidate PM 0.5; + check-out only → candidate AM 0.5; + no scan → candidate FULL 1.0. A missing-punch remark without a leave word is not leave. These are HIP-derived classifications, not proof of HR approval: contradictory/ambiguous rows are `needs_review`, `approval_status` stays `unverified`, nothing deducts a balance or invents an approval. Official `employee_leave` / `leave_balance` stay separate.

### D-2026-11-19-06 — November 2026 HIP file covers 1–18 November only
**Decision:** imported as given; reports state the data reaches only 18 Nov and that later days are "no data", not zero. Further days arrive with a later export.

### D-2026-11-19-07 — The sole executive keeps the executive role; leave review is built instead of an "admin" switch
**Decision:** the role column holds one value and `admin` sees only the employee directory, so changing the executive to `admin` would remove their data access. Owner chose: keep the role and build an executive-only review/approval screen (organization grant required; audited; approval never deducts balances). Three leave entries the owner stated directly were recorded with source `owner_manual_entry`, still `unverified`.
**Open:** whether an executive may approve their own leave (currently allowed and audited) — owner to decide.

### D-2026-11-19-08 — The unmapped leave device code is not onboarded
**Finding:** 30 leave records belong to one device code that is not in the roster, the identity mappings or any onboarding file and matches no employee. Its profile (scans every month Oct 2025 – Sep 2026, absent from Oct 2026) and a second unmapped code with 28 February-only rows match the two former employees in D-2026-11-18-01, whose scans stay `unmapped` and who never get an identity.
**Decision (default, no new approval given):** nothing is mapped or onboarded; those records stay skipped. Recording a former employee's leave would need a new owner decision plus authoritative HR evidence.
**Grade:** `VERIFIED` (profile) / `OWNER_DECISION` (D-2026-11-18-01 stands).

## 2026-11-20

### D-2026-11-20-01 — The personnel file is the source for profile fields
**Decision (owner):** position, division (`employees.department`), personnel type, status and title shown on "ข้อมูลของฉัน" come from the owner's personnel file. The import never creates an employee, never demotes a non-`user` role (the sole executive), and needs `--allow-admin-grant` to grant `admin`. Dry-run first; backup before any write.
**Grade:** `OWNER_DECISION`.

### D-2026-11-20-02 — Titles are shown on the profile page only
**Decision (owner):** the title (นาย / นาง / นางสาว / ดร. / ว่าที่ร้อยตรี) lives in `employees.title_th` (migration 033). `first_name_th` / `last_name_th` stay title-free so reports and exports print the same names. Four names were corrected from the file on the owner's confirmation.
**Grade:** `OWNER_DECISION`.

### D-2026-11-20-03 — "นักวิชาการพัสดุ" becomes a personnel type
**Decision (owner):** `employee_type` gains `procurement_academic` (migration 032), although the value reads like a position. Append-only enum; rollback refuses while a row uses it.
**Grade:** `OWNER_DECISION`.

### D-2026-11-20-04 — Production is the `prod-dark` stack; verify on the public domain
**Finding:** the public domain proxies `/attendance-v2/` to the `prod-dark` stack (port 8094). The `rae-attendance-v2-runtime` stack (8088) and `deploy/production/cutover.sh` are not what serves users.
**Decision:** every deploy is verified through the public domain; frontend swaps copy `index.html` last and never delete the dist directory.
**Grade:** `VERIFIED`.

### D-2026-11-20-05 — Brand
**Decision (owner):** main brand **RAE People Hub**; English subtitle "RAE Personnel Information and Services Center"; Thai subtitle "ศูนย์ข้อมูลและบริการบุคลากรสำนักวิจัยฯ"; the full Maejo University organization line is kept. Source: `frontend/src/config/organization.ts`. Display text only.
**Grade:** `OWNER_DECISION`.

## 2026-12-08

### D-2026-12-08-01 — Goal: V2 replaces opening HIP
**Decision (owner):** V2 pulls device logs every 1–5 minutes, computes attendance and serves the dashboard and
the monthly report, so nobody needs to open HIP for them. Device pulling is not built yet; the live path is still
the HIP CSV export.
**Grade:** `OWNER_DECISION`.

### D-2026-12-08-02 — V2 becomes official only after one full matching month
**Decision (owner):** V2 runs alongside HIP. V2 becomes the official record, and HIPezTime is retired, only after
V2 matches HIP for one full month.
**Grade:** `OWNER_DECISION`.

### D-2026-12-08-03 — The owner is the sole admin for time corrections, in V2
**Decision (owner):** time corrections are made in V2 by the owner only. A correction is stored as a manual row,
which recalculation, leave decisions and the backfill never overwrite.
**Grade:** `OWNER_DECISION`. **Open:** the correction screen does not exist yet (API only).

### D-2026-12-08-04 — Attendance rule AR-0001-R1 (HIP Daytime windows)
**Decision (owner):** supersedes the positional first/last rule of AR-0001 for new derivations. Everyone is on the
Daytime schedule: work 08:30–16:30, grace 0. Check-in = earliest scan in 05:00–12:00; check-out = latest scan in
14:00–23:30; other scans stay raw and go to admin review. Approved morning leave: earliest scan before 14:00 is the
check-in, on time up to 13:00. Approved afternoon leave: no missing check-out or early leave. Unapproved or
awaiting leave exempts nothing. Missing check-in is its own count, never added to late. Check-out and early leave
are judged after midnight. A day whose scans all fall outside the windows is admin review, not "no data"; a day
with no scans keeps the current behaviour. The earlier Phase A choices (12:00 cut-off, 5-minute merge, HIP in/out
type priority) are withdrawn. AR-0002 stays reserved for 2027.
**Assumptions to verify:** windows inclusive at both ends; all staff on Daytime.
**Grade:** `OWNER_DECISION` (rule) / `ASSUMPTION` (boundaries).
**Status:** implemented and merged to `main` in #148 (`e662e14`, 2026-12-08) — not deployed, no backfill.

### D-2026-12-08-05 — Rows stored under AR-0001 move only by a deliberate backfill
**Decision:** holiday recalculation keeps AR-0001 rows on AR-0001. Moving 2569 to R1 needs: deploy of PR #148,
a read-only dry run reviewed with the owner, a backup, and a separate approval of the apply step.
**Grade:** `OWNER_DECISION` (approval gates).

### D-2026-12-08-06 — 16 December 2026 is not an MJU holiday
**Superseded by D-2026-12-21-01.**
**Decision (owner):** 16 December 2026 is **not** an MJU holiday. Recorded only. Migration `037` seeded it as
`candidate`; the production calendar was not changed and no recalculation was run. Marking it as not approved in
V2 is a separate step that needs its own approval. A `candidate` date does not reduce working days, so attendance
totals are not affected meanwhile.
**Grade:** `OWNER_DECISION`.

### D-2026-12-08-07 — The repository stays public for now
**Decision (owner):** the GitHub repository stays public. Every commit must remain free of names, employee codes,
national IDs, addresses, server paths, serial numbers and credentials; the secret scan runs before each push.
Related: D-2026-10-21-08 (13-digit values in public history) is still open; checking it is a next action.
**Grade:** `OWNER_DECISION`.


### D-2026-12-17-01 — Leave requests are approved by the unit's committee, not by account role
**Decision (owner):** a contract employee's leave request passes up to four seats of the กอง's committee in order
(ตรวจสอบ, ตรวจสอบ, เห็นชอบ, อนุญาต). The owner sets the people per กอง; empty seats 1–3 are skipped, seat 4 is required.
The committee is snapshotted when the request is filed. Only the seat the request waits at, or an ADMIN, decides.
**Supersedes:** the 2026-12-15 approver rule (admin both stages, manager stage 0, executive off).
**Grade:** `OWNER_DECISION`. Implemented in PR #153; recorded in `docs/AUTHORIZATION_MODEL.md`.

### D-2026-12-17-02 — Deploy `main` including the previously undeployed PRs #148, #151, #152
**Decision (owner):** deploy `main` `0daa418` to production with migrations 038 and 039. This also put AR-0001-R1
(#148) and online leave requests (#151/#152) live. No backfill or recalculation was run; that remains a separate approval.
**Supersedes:** the 2026-12-08 note that #148 must not be deployed without approval.
**Grade:** `OWNER_DECISION`.

### D-2026-12-21-01 — 16 December 2026 is a special holiday
**Decision (owner):** 16 December 2026 is a special government holiday (วันหยุดราชการกรณีพิเศษ) and applies here. The owner
approved it in the production calendar on 2026-12-21; December then has 19 workdays.
**Supersedes:** D-2026-12-08-06.
**Grade:** `OWNER_DECISION`.

### D-2026-12-21-02 — A leaver stays in the reports of the time they worked
**Decision (owner):** an employee who leaves gets an end date. Sign-in closes at once; reports keep them up to the period
that contains their last day and drop them afterwards. The row and its history are never deleted.
**Grade:** `OWNER_DECISION`. Migration 042.

### D-2026-12-21-03 — The owner uses one account, `admin`, with full organization access
**Decision (owner):** the owner manages everything from one admin account. An ADMIN who also holds the organization grant gets
organization scope (holidays, HIP upload, reports, leave review); an ADMIN without the grant does not.
**Grade:** `OWNER_DECISION`. Implemented in PR #161.

### D-2026-12-21-04 — Executives see the whole organization and are not counted in attendance reports
**Decision (owner):** the people given the executive role hold organization scope on purpose. The four office executives do not
record attendance, so the attendance reports leave them out; this is set per person, not by role.
**Grade:** `OWNER_DECISION`. PRs #156 and #160, migration 041.

### D-2026-12-21-05 — Only the owner enters national IDs for SSO links
**Decision (owner):** links are created with `sso:link` on the server, and the owner types each national ID there. It is never sent
in chat, stored in clear or logged. The digits are visible while typing so they can be checked against the card.
**Grade:** `OWNER_DECISION`. PRs #157–#159.
