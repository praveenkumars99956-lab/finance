-- Auto Finance module foundation (additive, backward-compatible).
-- Creates isolated auto_* tables + feature flag. Does NOT alter existing loan tables/data.

begin;

-- Feature flag (default off => no behavior change for existing tenants)
alter table public.app_settings
  add column if not exists auto_finance_enabled boolean not null default false;

-- ---------------------------------------------------------------------------
-- Vehicles (asset identity / lifecycle)
-- ---------------------------------------------------------------------------
create table if not exists public.auto_vehicles (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  customer_id bigint references public.customers(id) on delete set null,
  finance_record_id bigint references public.finance_records(id) on delete set null,
  vin text,
  registration_number text,
  registration_state text,
  chassis_number text,
  engine_number text,
  make text,
  model text,
  variant text,
  manufacture_year integer,
  color text,
  vehicle_type text,
  fuel_type text,
  asset_status text not null default 'acquired',
  acquired_on date,
  acquisition_cost numeric(14,2),
  acquisition_source text,
  odometer_km numeric(12,2),
  notes text,
  is_active boolean not null default true,
  created_by uuid references auth.users(id),
  updated_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint auto_vehicles_asset_status_check check (asset_status in ('acquired','financed','active','delinquent','recovered','sold','closed'))
);

create unique index if not exists auto_vehicles_workspace_vin_uidx
  on public.auto_vehicles (workspace_id, upper(btrim(vin)))
  where vin is not null and btrim(vin) <> '';

create index if not exists auto_vehicles_workspace_idx on public.auto_vehicles (workspace_id);
create index if not exists auto_vehicles_customer_idx on public.auto_vehicles (customer_id);
create index if not exists auto_vehicles_finance_record_idx on public.auto_vehicles (finance_record_id);

-- ---------------------------------------------------------------------------
-- Hypothecation / ownership history (append-only by convention)
-- ---------------------------------------------------------------------------
create table if not exists public.auto_hypothecation_records (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  vehicle_id bigint not null references public.auto_vehicles(id) on delete cascade,
  finance_record_id bigint references public.finance_records(id) on delete set null,
  lender_name text,
  hypothecation_reference text,
  hypothecation_status text not null default 'pending',
  rc_owner_name text,
  ownership_holder text,
  registered_on date,
  released_on date,
  noc_reference text,
  noc_issued_on date,
  noc_issued_by uuid references auth.users(id),
  supersedes_id bigint references public.auto_hypothecation_records(id),
  remarks text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  constraint auto_hypothecation_status_check check (hypothecation_status in ('pending','active','released','noc_issued'))
);

create index if not exists auto_hypothecation_vehicle_idx on public.auto_hypothecation_records (vehicle_id);
create index if not exists auto_hypothecation_workspace_idx on public.auto_hypothecation_records (workspace_id);

-- ---------------------------------------------------------------------------
-- LTV evaluations (immutable history)
-- ---------------------------------------------------------------------------
create table if not exists public.auto_ltv_evaluations (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  vehicle_id bigint not null references public.auto_vehicles(id) on delete cascade,
  finance_record_id bigint references public.finance_records(id) on delete set null,
  vehicle_value numeric(14,2) not null,
  loan_amount numeric(14,2) not null,
  down_payment numeric(14,2) not null default 0,
  margin_amount numeric(14,2),
  ltv_ratio numeric(8,4) not null,
  risk_band text,
  valuation_source text,
  valuation_date date,
  calculation_method_version text not null default 'v1',
  calculated_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  constraint auto_ltv_ratio_check check (ltv_ratio >= 0)
);

create index if not exists auto_ltv_vehicle_idx on public.auto_ltv_evaluations (vehicle_id);
create index if not exists auto_ltv_finance_record_idx on public.auto_ltv_evaluations (finance_record_id);

-- ---------------------------------------------------------------------------
-- Depreciation profiles + entries
-- ---------------------------------------------------------------------------
create table if not exists public.auto_depreciation_profiles (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  vehicle_id bigint not null references public.auto_vehicles(id) on delete cascade,
  method text not null default 'straight_line',
  rate_percent numeric(8,4),
  residual_value numeric(14,2) not null default 0,
  basis_value numeric(14,2) not null,
  start_date date not null,
  end_date date,
  is_active boolean not null default true,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint auto_depr_method_check check (method in ('straight_line','reducing_balance','manual'))
);

create table if not exists public.auto_depreciation_entries (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  profile_id bigint not null references public.auto_depreciation_profiles(id) on delete cascade,
  vehicle_id bigint not null references public.auto_vehicles(id) on delete cascade,
  period_start date,
  period_end date not null,
  opening_value numeric(14,2) not null,
  depreciation_amount numeric(14,2) not null,
  closing_value numeric(14,2) not null,
  source text not null default 'scheduled',
  posted_at timestamptz not null default now(),
  posted_by uuid references auth.users(id),
  constraint auto_depr_source_check check (source in ('scheduled','manual','revaluation')),
  constraint auto_depr_amount_check check (depreciation_amount >= 0)
);

create unique index if not exists auto_depr_entries_period_uidx
  on public.auto_depreciation_entries (profile_id, period_end, source);
create index if not exists auto_depr_entries_vehicle_idx on public.auto_depreciation_entries (vehicle_id);

-- ---------------------------------------------------------------------------
-- Flexible repayment terms (extends existing repayment_schedule; no changes)
-- ---------------------------------------------------------------------------
create table if not exists public.auto_repayment_terms (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  finance_record_id bigint not null references public.finance_records(id) on delete cascade,
  schedule_type text not null default 'monthly',
  installment_count integer,
  installment_amount numeric(14,2),
  interest_rate numeric(8,4),
  balloon_amount numeric(14,2) not null default 0,
  grace_days integer not null default 0,
  adjustment_reason text,
  effective_from date not null default current_date,
  version integer not null default 1,
  previous_terms_id bigint references public.auto_repayment_terms(id),
  status text not null default 'active',
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  constraint auto_repayment_terms_schedule_type_check check (schedule_type in ('daily','weekly','monthly','custom','balloon','step_up','step_down')),
  constraint auto_repayment_terms_status_check check (status in ('active','superseded','cancelled'))
);

create index if not exists auto_repayment_terms_finance_idx on public.auto_repayment_terms (finance_record_id);

-- ---------------------------------------------------------------------------
-- Penalty rules + ledger (accruals/waivers/audit history)
-- ---------------------------------------------------------------------------
create table if not exists public.auto_penalty_rules (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  name text not null,
  applies_to text not null default 'overdue',
  calc_type text not null default 'flat',
  value numeric(14,4) not null default 0,
  grace_days integer not null default 0,
  cap_amount numeric(14,2),
  is_active boolean not null default true,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint auto_penalty_rules_applies_to_check check (applies_to in ('overdue','late_payment','bounce','other')),
  constraint auto_penalty_rules_calc_type_check check (calc_type in ('flat','percent_per_day','percent_of_due'))
);

create table if not exists public.auto_penalty_ledger (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  finance_record_id bigint not null references public.finance_records(id) on delete cascade,
  vehicle_id bigint references public.auto_vehicles(id) on delete set null,
  rule_id bigint references public.auto_penalty_rules(id) on delete set null,
  due_date date,
  as_of_date date not null default current_date,
  days_overdue integer not null default 0,
  base_amount numeric(14,2) not null default 0,
  penalty_amount numeric(14,2) not null default 0,
  status text not null default 'accrued',
  waiver_reason text,
  waived_by uuid references auth.users(id),
  waived_at timestamptz,
  posted_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  constraint auto_penalty_ledger_status_check check (status in ('accrued','waived','reversed','paid'))
);

create index if not exists auto_penalty_ledger_finance_idx on public.auto_penalty_ledger (finance_record_id);
create unique index if not exists auto_penalty_ledger_idempotent_uidx
  on public.auto_penalty_ledger (finance_record_id, rule_id, due_date, as_of_date)
  where rule_id is not null and due_date is not null;

-- ---------------------------------------------------------------------------
-- NOC workflow (auditable)
-- ---------------------------------------------------------------------------
create table if not exists public.auto_noc_requests (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  vehicle_id bigint not null references public.auto_vehicles(id) on delete cascade,
  finance_record_id bigint references public.finance_records(id) on delete set null,
  status text not null default 'draft',
  requested_by uuid references auth.users(id),
  requested_at timestamptz,
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  generated_by uuid references auth.users(id),
  generated_at timestamptz,
  issued_at timestamptz,
  rejected_reason text,
  document_ref text,
  document_url text,
  remarks text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint auto_noc_status_check check (status in ('draft','requested','approved','generated','issued','rejected','cancelled'))
);

create index if not exists auto_noc_vehicle_idx on public.auto_noc_requests (vehicle_id);

-- ---------------------------------------------------------------------------
-- Insurance policies + expiry alerts (auditable)
-- ---------------------------------------------------------------------------
create table if not exists public.auto_insurance_policies (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  vehicle_id bigint not null references public.auto_vehicles(id) on delete cascade,
  insurer_name text,
  policy_number text,
  policy_type text,
  start_date date,
  expiry_date date not null,
  premium_amount numeric(14,2),
  status text not null default 'active',
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint auto_insurance_status_check check (status in ('active','expired','cancelled'))
);

create table if not exists public.auto_insurance_alerts (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  policy_id bigint not null references public.auto_insurance_policies(id) on delete cascade,
  vehicle_id bigint not null references public.auto_vehicles(id) on delete cascade,
  alert_date date not null,
  channel text not null default 'in_app',
  status text not null default 'pending',
  message text,
  sent_at timestamptz,
  acknowledged_by uuid references auth.users(id),
  acknowledged_at timestamptz,
  created_at timestamptz not null default now(),
  constraint auto_insurance_alert_status_check check (status in ('pending','sent','acknowledged','dismissed')),
  constraint auto_insurance_alert_channel_check check (channel in ('in_app','sms','email','whatsapp'))
);

create unique index if not exists auto_insurance_alert_uidx
  on public.auto_insurance_alerts (policy_id, alert_date, channel);
create index if not exists auto_insurance_expiry_idx on public.auto_insurance_policies (expiry_date);

-- ---------------------------------------------------------------------------
-- Asset recovery workflow (auditable)
-- ---------------------------------------------------------------------------
create table if not exists public.auto_recovery_cases (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  vehicle_id bigint not null references public.auto_vehicles(id) on delete cascade,
  finance_record_id bigint references public.finance_records(id) on delete set null,
  assigned_agent_id bigint references public.agents(id) on delete set null,
  status text not null default 'open',
  reason text,
  opened_by uuid references auth.users(id),
  opened_at timestamptz not null default now(),
  closed_by uuid references auth.users(id),
  closed_at timestamptz,
  outcome_notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint auto_recovery_status_check check (status in ('open','notice_sent','field_visit','recovered','legal','settled','closed'))
);

create table if not exists public.auto_recovery_events (
  id bigint generated always as identity primary key,
  workspace_id uuid not null default coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid),
  case_id bigint not null references public.auto_recovery_cases(id) on delete cascade,
  event_type text not null,
  event_at timestamptz not null default now(),
  actor_user_id uuid references auth.users(id),
  notes text,
  evidence_url text,
  geo_lat numeric(10,7),
  geo_lng numeric(10,7),
  created_at timestamptz not null default now()
);

create index if not exists auto_recovery_case_vehicle_idx on public.auto_recovery_cases (vehicle_id);
create index if not exists auto_recovery_events_case_idx on public.auto_recovery_events (case_id);

-- ---------------------------------------------------------------------------
-- RLS (conservative: workspace-isolated; admin-managed). Uses existing helpers.
-- ---------------------------------------------------------------------------
alter table public.auto_vehicles enable row level security;
alter table public.auto_hypothecation_records enable row level security;
alter table public.auto_ltv_evaluations enable row level security;
alter table public.auto_depreciation_profiles enable row level security;
alter table public.auto_depreciation_entries enable row level security;
alter table public.auto_repayment_terms enable row level security;
alter table public.auto_penalty_rules enable row level security;
alter table public.auto_penalty_ledger enable row level security;
alter table public.auto_noc_requests enable row level security;
alter table public.auto_insurance_policies enable row level security;
alter table public.auto_insurance_alerts enable row level security;
alter table public.auto_recovery_cases enable row level security;
alter table public.auto_recovery_events enable row level security;

do $$
declare
  t text;
  tables text[] := array[
    'auto_vehicles','auto_hypothecation_records','auto_ltv_evaluations',
    'auto_depreciation_profiles','auto_depreciation_entries','auto_repayment_terms',
    'auto_penalty_rules','auto_penalty_ledger','auto_noc_requests',
    'auto_insurance_policies','auto_insurance_alerts','auto_recovery_cases','auto_recovery_events'
  ];
begin
  foreach t in array tables loop
    execute format('drop policy if exists %I on public.%I', t || '_workspace_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_workspace_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_workspace_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_workspace_delete', t);

    execute format($p$
      create policy %I on public.%I
      for select to authenticated
      using (
        workspace_id = coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid)
        and coalesce(public.current_user_role(), '') in ('admin','agent')
      )
    $p$, t || '_workspace_select', t);

    execute format($p$
      create policy %I on public.%I
      for insert to authenticated
      with check (
        workspace_id = coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid)
        and coalesce(public.current_user_role(), '') = 'admin'
      )
    $p$, t || '_workspace_insert', t);

    execute format($p$
      create policy %I on public.%I
      for update to authenticated
      using (
        workspace_id = coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid)
        and coalesce(public.current_user_role(), '') = 'admin'
      )
      with check (
        workspace_id = coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid)
        and coalesce(public.current_user_role(), '') = 'admin'
      )
    $p$, t || '_workspace_update', t);

    execute format($p$
      create policy %I on public.%I
      for delete to authenticated
      using (
        workspace_id = coalesce(public.finance_current_workspace_id(), '00000000-0000-4000-8000-000000000001'::uuid)
        and coalesce(public.current_user_role(), '') = 'admin'
      )
    $p$, t || '_workspace_delete', t);
  end loop;
end $$;

-- Table privileges (required for PostgREST/authenticated access)
grant select, insert, update, delete on table public.auto_vehicles to authenticated;
grant select, insert, update, delete on table public.auto_hypothecation_records to authenticated;
grant select, insert, update, delete on table public.auto_ltv_evaluations to authenticated;
grant select, insert, update, delete on table public.auto_depreciation_profiles to authenticated;
grant select, insert, update, delete on table public.auto_depreciation_entries to authenticated;
grant select, insert, update, delete on table public.auto_repayment_terms to authenticated;
grant select, insert, update, delete on table public.auto_penalty_rules to authenticated;
grant select, insert, update, delete on table public.auto_penalty_ledger to authenticated;
grant select, insert, update, delete on table public.auto_noc_requests to authenticated;
grant select, insert, update, delete on table public.auto_insurance_policies to authenticated;
grant select, insert, update, delete on table public.auto_insurance_alerts to authenticated;
grant select, insert, update, delete on table public.auto_recovery_cases to authenticated;
grant select, insert, update, delete on table public.auto_recovery_events to authenticated;
grant usage, select on all sequences in schema public to authenticated;

notify pgrst, 'reload schema';

commit;
