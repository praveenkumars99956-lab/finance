# Finance App

A full-stack finance management application for lending operations, collections, agent workflows, and vehicle Auto Finance recovery.

**Repository:** https://github.com/praveenkumars99956-lab/finance

## Overview

This project is a role-based finance platform with separate Admin and Agent experiences. It supports loan lifecycle operations (daily/weekly/monthly/interest-only), customer and collection management, agent settlement, audit/recycle-bin workflows, and a feature-flagged Auto Finance module for vehicle-backed lending and recovery.

## Key Features

### Admin
- Dashboard and reports (collections, pending, portfolio views)
- Customer management and loan records (daily/weekly/monthly/interest-only)
- Collection/payment tracking and evidence workflows
- Agent management, assignments, and settlement
- Settings (workspace/title/profile controls, module toggles)
- Audit logs and recycle bin
- **Auto Finance module** (behind `auto_finance_enabled` flag)
  - Vehicle asset records and LTV evaluation
  - KYC/verification document capture (Aadhaar/RC/mParivahan/challan/Jameen proof etc.)
  - Commission and repayment schedule handling
  - Penalty rules/accrual/waiver tracking
  - Endorsement, NOC, insurance, recovery/cease case workflow
  - Recovery case assignment to agents

### Agent
- Agent dashboard, today/pending/history/customer views
- Collection flow and settlement summary/profile
- **Agent Auto Finance** (`/agent/auto-finance`, flag-aware)
  - View assigned recovery cases only (RLS-scoped)
  - Update cease/recovery status
  - Upload/view case documents
  - Link penalties and view recovery history
  - No admin-only actions (no asset creation, NOC generation, settings, LTV save, insurance policy setup)

## Tech Stack

- **Frontend:** React + Vite, React Router, Redux Toolkit, i18next (6 locales: en/hi/kn/ml/ta/te)
- **Backend/Data:** Supabase (Postgres, Auth, RLS, Storage, Edge Functions)
- **Testing:** Vitest + Testing Library (frontend), Playwright config present
- **Deploy (sample stack):** Docker Compose + HAProxy + Nginx + API replicas (`deploy/`)

## Project Structure

```text
frontend/                 React/Vite web app
  src/pages/admin/        Admin pages (includes AutoFinance)
  src/pages/agent/        Agent pages (includes AgentAutoFinance)
  src/components/         Shared/admin/agent UI components
  src/services/           Supabase/data services
  src/i18n/locales/       Locale JSON files (en/hi/kn/ml/ta/te)
supabase/
  migrations/             SQL migrations (RLS/workspace/Auto Finance)
  functions/              Edge Functions (admin workspace provisioning etc.)
deploy/                   Docker/HAProxy/Postgres/Redis deployment sample
docs/                     Module notes (Auto Finance)
```

## Local Development (Frontend)

### Prerequisites
- Node.js 18+ (Node 20+ recommended)
- npm
- A Supabase project (URL + anon key)

### Setup

```bash
cd frontend
npm install
```

Create `frontend/.env` (or `.env.local`) with:

```dotenv
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-anon-key

# Optional: API gateway for offline sync replay (leave empty for Supabase-only mode)
VITE_API_URL=

# Optional RBAC email bindings
VITE_ADMIN_EMAILS=
VITE_AGENT_EMAILS=
VITE_ADMIN_EMAIL_DOMAINS=
VITE_RBAC_STRICT=false
```

Run:

```bash
npm run dev
```

## Checks

From `frontend/`:

```bash
npm run lint
npm run test
npm run build
npm run i18n:check
```

## Database / Supabase

Apply migrations to your Supabase project (Supabase CLI or SQL workflow used by your team).

Auto Finance migrations (apply in order, including the agent-access migration):

- `supabase/migrations/20261217120000_add_auto_finance_module_foundation.sql`
- `supabase/migrations/20261217123000_fix_auto_finance_rls_policies.sql`
- `supabase/migrations/20261217124500_fix_auto_finance_rls_policies_v2.sql`
- `supabase/migrations/20261217130000_grant_auto_finance_table_access.sql`
- `supabase/migrations/20261217131500_add_auto_finance_kyc_commission_recovery.sql`
- `supabase/migrations/20261217133000_complete_auto_finance_workflows.sql`
- `supabase/migrations/20261217140000_fix_auto_finance_workflow_gaps.sql`
- `supabase/migrations/20261217141000_add_auto_commission_installments.sql`
- `supabase/migrations/20261220164500_agent_auto_finance_access.sql`

After migrations:
1. Enable `auto_finance_enabled` in Admin Settings.
2. Create/select a vehicle and recovery case in `/auto-finance`.
3. Assign the recovery case to an agent.
4. Log in as that agent and verify `/agent/auto-finance`.

## Vercel Services Deployment

The repository root `vercel.json` defines one Vercel project with two services:

- `backend` — Express API under `backend/`. It stays **internal**; the browser does not call it directly.
- `frontend` — Vite SPA under `frontend/`. It is the only public service and also contains the `/api/*` proxy function.

Public routing:

- `/api/*` → `frontend/api/[...path].js`
- everything else → the Vite SPA

The frontend proxy calls the backend through the injected `BACKEND_URL` service binding. Do not set `BACKEND_URL` yourself; Vercel injects it at runtime.

To deploy:

1. Import `https://github.com/praveenkumars99956-lab/finance` in Vercel and keep the repository root as the project root.
2. Set frontend build variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and optional RBAC variables from `frontend/.env.example`. Leave `VITE_API_URL` unset; `npm run build:vercel` sets it to `same-origin`.
3. Set backend runtime variables: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, plus optional `JWT_ISSUER`, `JWT_AUDIENCE`, `JWT_ACCESS_TTL`, `JWT_REFRESH_TTL`, and `SYNC_MAX_BATCH`.
4. Deploy. Add the final Vercel URL to your resume once deployed.

For local services testing, run `npx vercel dev --local` from the repository root.

## Deployment (Sample)

See `deploy/README.md` for the Docker Compose + HAProxy deployment quick start.

Quick start:

```bash
docker compose -f deploy/docker-compose.yml up -d --build
```

Before running, configure `deploy/.env` (see `deploy/README.md`) and apply Supabase migrations.

## Security Notes

- Do not commit secrets (`.env`, `deploy/.env`, tokens).
- Supabase RLS/workspace policies are used for data isolation.
- Auto Finance agent access is scoped to assigned recovery cases.

## Resume Summary (Suggested)

Built a role-based finance management web app (React/Vite + Supabase) with admin/agent portals, loan/collection workflows, i18n, and a feature-flagged Auto Finance module including RLS-scoped agent recovery operations, document capture, and audit-friendly status workflows.
