# Auto Finance Module (Proposal + Implementation Plan)

## 1) Inspection summary (existing architecture)

**Stack / shape**
- Frontend: React + Vite (`frontend/src`), routes in `frontend/src/App.jsx`, admin shell/nav in `frontend/src/components/AdminLayout.jsx`, admin pages under `frontend/src/pages/admin/*`.
- Backend: Supabase Postgres (migrations in `supabase/migrations`), RPCs for schedule generation/payment posting (`generate_*_schedule`, `record_*_payment`), edge functions in `supabase/functions/*`.
- Core domain tables (inferred from code/RPCs): `customers`, `finance_records`, `repayment_schedule`, `finance_payments`, `collection_categories`, `category_agent_assignments`, `agents`, `profiles`, `app_settings`, `security_audit_logs`, recycle-bin tables/RPCs.
- Multi-tenancy: workspace-scoped data via `workspace_id` and helpers like `public.finance_current_workspace_id()`; restrictive workspace-isolation guard policies are used on finance tables (see workspace migrations).
- Access control: profile role + optional `public.current_user_role()` RPC (`frontend/src/services/access.js` / `rbac.js`); RLS policies enforce admin/agent access.
- Audit: `frontend/src/services/auditLog.js` writes to `security_audit_logs`.
- Settings: `app_settings` (workspace-scoped) with additive columns added by migrations.

**Existing loan modules**
- Daily/Weekly/Monthly/Interest-Only each have create/manage admin pages and RPC-backed schedule/payment flows.
- `finance_records.finance_type` distinguishes products; schedules/payments are generic (`repayment_schedule`, `finance_payments`).
- Loan Portfolio (`LoanTypes.jsx`) aggregates by finance type and links to product pages.

## 2) Integration points

- **Data**: link auto-finance vehicle/collateral records to existing `customers` and (optionally) `finance_records` (`finance_type = 'auto'`) so repayment/collection/reports can reuse existing ledgers.
- **UI**: add an Admin route/page (`/auto-finance`) and nav entry only. Existing pages such as Loan Portfolio are not modified.
- **Settings/feature flag**: `app_settings.auto_finance_enabled` (default `false`) gates visibility/rollout without breaking existing tenants.
- **Audit**: reuse `writeAuditLog` / `security_audit_logs` for vehicle, NOC, insurance, recovery events.
- **Permissions/RLS**: reuse workspace isolation + role checks (`current_user_role()` / admin patterns). Agents get read/limited-update only for assigned recovery/collection tasks (phase-gated).
- **Notifications**: insurance-expiry alerts use a scheduled job (Supabase cron/Edge Function) writing alert rows/audit events; UI surfaces due/overdue alerts.

## 3) Compatibility risks & assumptions

- **Risk (low)**: additive migrations only; no existing columns/tables altered except adding nullable/defaulted `app_settings.auto_finance_enabled`.
- **Risk (medium)**: RLS helpers/policy naming must match deployed DB conventions; migration uses conservative admin+workspace policies and should be validated in staging.
- **Risk (medium)**: existing reports/portfolio may not count `auto` type until explicitly included; handled by additive UI/service mapping (no existing type behavior changed).
- **Assumption**: `finance_records` remains the loan ledger source of truth; auto-finance uses it for loan amounts/schedule linkage (no duplicate ledger).
- **Assumption**: NOC generation is an auditable document workflow record (status + generated artifact metadata) rather than a legal PDF template engine in v1.
- **Assumption**: “Insurance-expiry alerts” are in-app/audit/dashboard alerts in v1; SMS/email delivery can be plugged in later via existing notification channels.
- **Breaking-change flags**: none required for v1 foundation. A breaking change would be required only if we forced existing loan flows to depend on vehicle records or changed `finance_records` constraints.

## 4) Proposed data model (additive)

All new tables include `id`, `workspace_id uuid not null default coalesce(public.finance_current_workspace_id(),'00000000-0000-4000-8000-000000000001'::uuid)`, audit timestamps, and `created_by/updated_by` where useful.

### 4.1 `auto_vehicles`
- `customer_id` FK -> `customers(id)` (owner/borrower context)
- `finance_record_id` FK -> `finance_records(id)` nullable (link when financed)
- identity: `vin` (unique per workspace, normalized), `registration_number`, `registration_state`, `chassis_number`, `engine_number`, `make`, `model`, `variant`, `manufacture_year`, `color`, `vehicle_type`, `fuel_type`
- status: `asset_status` (`acquired|financed|active|delinquent|recovered|sold|closed`)
- acquisition: `acquired_on`, `acquisition_cost`, `acquisition_source`, `odometer_km`
- soft-delete metadata (for recycle-bin parity later) / `is_active`

### 4.2 `auto_hypothecation_records`
- `vehicle_id` FK, `finance_record_id` FK
- `lender_name`, `hypothecation_reference`, `hypothecation_status` (`pending|active|released|noc_issued`)
- `registered_on`, `released_on`, `noc_reference`, `noc_issued_on`, `noc_issued_by`
- `ownership_holder` / `rc_owner_name`, `remarks`
- history preserved by append-only rows (new row per status change) + `supersedes_id`.

### 4.3 `auto_ltv_evaluations`
- `vehicle_id` FK, `finance_record_id` FK nullable
- inputs: `vehicle_value`, `loan_amount`, `down_payment`, `margin_amount`, `valuation_source`, `valuation_date`
- computed: `ltv_ratio` (numeric), `ltv_band`/`risk_band`
- `calculated_by`, `calculation_method_version`, immutable history (insert-only).

### 4.4 `auto_depreciation_profiles` + `auto_depreciation_entries`
- profile: `vehicle_id`, `method` (`straight_line|reducing_balance|manual`), `rate_percent`, `residual_value`, `start_date`, `end_date`, `basis_value`, `is_active`
- entries: `profile_id`, `period_start`, `period_end`, `opening_value`, `depreciation_amount`, `closing_value`, `source` (`scheduled|manual|revaluation`), `posted_at`.

### 4.5 `auto_repayment_terms` (extends existing schedule)
- `finance_record_id` FK (unique)
- `schedule_type` (`daily|weekly|monthly|custom|balloon|step_up|step_down`)
- `installment_count`, `installment_amount`, `interest_rate`, `balloon_amount`, `grace_days`
- `adjustment_reason`, `effective_from`, `version`, `previous_terms_id` (history).

### 4.6 `auto_penalty_rules`, `auto_penalty_ledger`
- rules: `workspace_id`, `name`, `applies_to` (`overdue|late_payment|bounce|other`), `calc_type` (`flat|percent_per_day|percent_of_due`), `value`, `grace_days`, `cap_amount`, `active`
- ledger: `finance_record_id`, `vehicle_id` nullable, `rule_id`, `due_date`, `days_overdue`, `base_amount`, `penalty_amount`, `status` (`accrued|waived|reversed|paid`), `waived_reason`, `waived_by`, `posted_at`.

### 4.7 Workflow tables (auditable)
- `auto_noc_requests`: `vehicle_id`, `finance_record_id`, `status` (`draft|requested|approved|generated|issued|rejected|cancelled`), `requested_by/at`, `approved_by/at`, `generated_by/at`, `issued_at`, `document_ref`, `document_url`, `remarks`.
- `auto_insurance_policies`: `vehicle_id`, `insurer`, `policy_number`, `policy_type`, `start_date`, `expiry_date`, `premium_amount`, `status`.
- `auto_insurance_alerts`: `policy_id`, `alert_date`, `channel` (`in_app`), `status` (`pending|sent|acknowledged|dismissed`), `sent_at`, `acknowledged_by`, unique per policy+alert_date.
- `auto_recovery_cases`: `vehicle_id`, `finance_record_id`, `status` (`open|notice_sent|field_visit|recovered|legal|settled|closed`), `reason`, `assigned_agent_id` nullable, `opened_at/by`, `closed_at/by`, `outcome_notes`.
- `auto_recovery_events`: `case_id`, `event_type`, `event_at`, `actor_user_id`, `notes`, `evidence_url`, `geo_lat/lng` optional (append-only audit trail).

## 5) APIs / interfaces (backward-compatible)

### DB/RPC (additive)
- `auto_finance_create_vehicle(payload jsonb)` / table CRUD via PostgREST with RLS.
- `auto_finance_record_ltv(vehicle_id, finance_record_id, inputs...)` -> inserts evaluation + returns ratio.
- `auto_finance_post_depreciation(profile_id, period_end)` -> inserts entry (idempotent per period).
- `auto_finance_accrue_penalties(finance_record_id, as_of_date)` -> idempotent ledger inserts.
- `auto_finance_transition_noc(request_id, next_status, note)` / recovery/insurance transitions with audit checks.

### Frontend service interfaces
- `frontend/src/services/autoFinance.js`
  - `listAutoVehicles()`, `createAutoVehicle()`, `updateAutoVehicle()`
  - `calculateLtv({ vehicleValue, loanAmount, downPayment })`
  - `buildDepreciationSchedule({ method, basisValue, ratePercent, residualValue, periods })`
  - `computePenalty({ rule, overdueDays, baseAmount })`
  - workflow helpers: `createNocRequest`, `transitionNocStatus`, `listInsuranceAlerts`, `createRecoveryCase`, `addRecoveryEvent`

### Integration contract
- Existing loan pages/services remain unchanged.
- Auto Finance reads/writes only new tables + optionally links to existing `customers`/`finance_records`.
- Feature flag off => module hidden from nav (or shows disabled state) and no background jobs run.

## 6) Permissions / workflow states

**Permissions (proposed)**
- Admin: full CRUD on module tables within workspace; approve/generate/issue NOC; waive penalties; open/close recovery.
- Agent: read assigned vehicle/recovery cases; append recovery events/evidence; no rule/config/NOC-approval rights.
- System/scheduler: insert insurance alerts and scheduled depreciation/penalty accrual rows.

**Workflow states**
- NOC: `draft -> requested -> approved -> generated -> issued` (+ `rejected/cancelled`).
- Insurance alert: `pending -> sent -> acknowledged|dismissed`.
- Recovery case: `open -> notice_sent/field_visit/legal -> recovered|settled -> closed`.
- Hypothecation: `pending -> active -> noc_issued -> released`.
- All transitions write audit log + event row; invalid transitions rejected.

## 7) Implementation plan (phased, non-breaking)

1. **Foundation (this change, safe):** additive migrations + feature flag + docs + service/calculation utils + admin page shell/route/nav behind flag.
2. **Loan linkage:** create/select `finance_records` with `finance_type='auto'` and link vehicle; reuse existing schedule/payment RPCs.
3. **Workflows:** NOC/recovery/insurance tables + transition RPCs + audit events + UI actions.
4. **Automation:** scheduled insurance-expiry alert job and penalty/depreciation posting jobs (idempotent).
5. **Hardening:** RLS policy tests, E2E, report integration, recycle-bin coverage.

## 8) Rollback / deployment

- Deploy additive migrations first; they do not modify existing data.
- Keep `auto_finance_enabled=false` by default; enable per workspace after validation.
- Rollback: disable feature flag; hide route/nav. Tables can remain (unused) with no impact. If needed, drop only new `auto_*` objects in reverse dependency order.
- No existing behavior change unless feature flag is enabled and users enter the module. 

## 9) Tests (required)

- Unit: LTV calculation/history inputs, depreciation schedule methods, penalty accrual/waiver math, workflow transition guards.
- Integration (DB): RLS workspace isolation, idempotent alert/accrual posting, FK integrity to customers/finance_records.
- Regression: existing loan type create/manage/payment flows unchanged with flag off.
- Failure handling: invalid VIN/duplicate registration per workspace, invalid transition, missing policy/rule, scheduler rerun idempotency.

## 10) Implemented migrations (apply in this order)

1. `20261217120000_add_auto_finance_module_foundation.sql` — base `auto_*` tables, feature flag, RLS, grants.
2. `20261217123000_fix_auto_finance_rls_policies.sql` — first RLS correction.
3. `20261217124500_fix_auto_finance_rls_policies_v2.sql` — workspace-boundary RLS used by the module.
4. `20261217130000_grant_auto_finance_table_access.sql` — fixes `permission denied for table auto_vehicles`.
5. `20261217131500_add_auto_finance_kyc_commission_recovery.sql` — KYC fields/documents, commission loans, endorsement history, cease statuses/links, private storage bucket.
6. `20261217133000_complete_auto_finance_workflows.sql` — mParivahan status, hypothecation endorsement status, flexible repayment installments.
7. `20261217140000_fix_auto_finance_workflow_gaps.sql` — nullable finance-record links, identity-sequence grants, indexed penalty lookups, workspace-scoped document storage paths.
8. `20261217141000_add_auto_commission_installments.sql` — persisted monthly commission installment ledger with payment-status tracking.

`Success. No rows returned` in the Supabase SQL Editor is expected for these DDL migrations.

## 11) Implemented workflow coverage

- Verification/KYC: registration number, mParivahan check/reference/status, “No fine, no case”, challan status/reference, Aadhar number/status/upload, RC book status with customer + finance/bank name validation, Car Details/DO Sheet/Jameen Proof uploads, document submission status.
- Loan/commission/repayment: monthly commission at a configurable rate per ₹1,00,000 with its own persisted installment ledger and payment status; versioned flexible repayment terms with generated installments, amount/status editing, adjustment source/reason, and an instant penalty calculator plus accrual/waiver ledger.
- Lifecycle: endorsement/hypothecation states `Not Determined`, `Completed`, `Cleared` with reference/notes history; recovery cases with `Cease` status, date, reference, notes, and linked penalty records.
- Documents are stored in the private `auto-finance-documents` bucket under `<workspace_id>/<vehicle_id>/...` and opened through short-lived signed URLs.

External challan/mParivahan/Aadhar authority validation is not automated; those steps are recorded as operator-verified statuses/references with an auditable trail.
