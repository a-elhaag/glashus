# Glashus

> Drive shows you your files. Glashus shows who can see them.

Glashus is an exposure-aware personal cloud drive built on Google Cloud and Firebase. Uploads land in a private quarantine bucket and are scanned before they enter encrypted storage. The app shows who can see each file.

## Features

- Upload by drag and drop, folders, search, trash and version history, with a 10 GB quota per user
- Virus scan on every upload (ClamAV), with live status, alerts and a notifications page
- Sensitive data check (Sensitive Data Protection) for text files up to 10 MB: IBANs, card numbers, national IDs, keys and passwords. PDF, Office files and images are not inspected
- Share links with expiry, download limit and PIN; redacted copies for text files; one page to revoke them
- Built-in PDF viewer with search, text selection, zoom and full screen; Office files are converted to PDF
- Canary files, activity log and exposure score

AI features live on the `ai-features` branch and are not part of `main`.

## Team

Cloud Computing (SET 472), Egyptian Chinese University

| Name | Student ID |
| --- | --- |
| Anas Ahmed | 192200122 |
| Sohaila Tamer | 192200251 |
| Youstina Adel | 192200148 |
| Farida Hassan | 192200221 |
| Ruba Tarek | 192200243 |

## Docs

- Product, architecture, security, data model, and costs: [`docs/glashus-project-docs.md`](docs/glashus-project-docs.md)
- Team ownership, week plan, and repo rules: [`docs/team-and-workflow.md`](docs/team-and-workflow.md)
- Design tokens and UI boards: [`design/README.md`](design/README.md)
- Infrastructure & Terraform import guide: [`infra/README.md`](infra/README.md)

## Monorepo Structure

- `apps/web` — Next.js App Router frontend, Tailwind v4, Firebase Web client (`apps/web/lib/firebase.ts`), typed API client (`apps/web/lib/api.ts`)
- `packages/ui` — Shared shadcn/ui & Glashus components
- `packages/schema` — Shared Zod v4 + OpenAPI schemas and platform quota constants (`@workspace/schema`)
- `packages/sdk` — Typed `openapi-fetch` client generated from `services/api/openapi.json` (`@workspace/sdk`)
- `packages/crypto` — Cloud KMS envelope encryption and chunking/hashing helpers (`@workspace/crypto`)
- `services/api` — Hono + `@hono/zod-openapi` API (`@workspace/api`) with Firebase JWT middleware and ownership helpers
- `services/scanner` — ClamAV and Sensitive Data Protection worker, started by Eventarc ([README](services/scanner/README.md))
- `services/preview` — LibreOffice Office-to-PDF converter ([README](services/preview/README.md))
- `services/functions` — `delivery-cleanup` Cloud Function that deletes expired download copies
- `services/jobs` — Cleanup jobs for trash, old versions and unused chunks, run nightly as the `glashus-cleanup` Cloud Run job (deployed by hand, started by Cloud Scheduler)
- `infra/` — Terraform configuration for GCP APIs, storage, Firestore, KMS, IAM, and Artifact Registry
- `firestore.rules`, `firestore.indexes.json`, `firebase.json`, `.firebaserc` — Firebase Auth & Firestore security config

## Dev Environment (`glashus-dev`)

Provisioned in `us-central1`:

- **Project:** `glashus-dev` (Billing enabled; 15 GCP/Firebase APIs active)
- **Storage:** Private buckets `glashus-dev-quarantine`, `glashus-dev-clean`, `glashus-dev-delivery` (short-lived download copies) and `glashus-dev-clamav-db` (virus signatures)
- **Firestore:** `(default)` Native Standard database in `us-central1` with owner-only read rules and client writes denied (`firestore.rules`)
- **Cloud KMS:** Key ring `glashus-dev` and symmetric software key `master-kek`
- **IAM:** Least-privilege service accounts `glashus-api`, `glashus-scanner`, `glashus-delivery-cleanup`, `glashus-jobs` and `glashus-scheduler`; `glashus-web` and `glashus-preview` have no roles (no human IAM bindings on `master-kek`)
- **Artifact Registry:** Docker repo `us-central1-docker.pkg.dev/glashus-dev/glashus`
- **Firebase Auth:** Web app `glashus-web` with Email/Password and Google Sign-In enabled

## Local Development

1. Install dependencies:

   ```bash
   pnpm install
   ```

2. Configure environment files:

   ```bash
   cp apps/web/.env.example apps/web/.env.local
   cp services/api/.env.example services/api/.env.local
   ```

   Fill in your Firebase Web SDK values in `apps/web/.env.local` (for `glashus-dev`, run `npx -y firebase-tools@latest apps:sdkconfig web <APP_ID> --project glashus-dev`).

3. Authenticate Application Default Credentials for local `services/api` calls against Firestore:

   ```bash
   gcloud auth application-default login
   ```

4. Common commands:

   ```bash
   pnpm sdk:generate   # Build @workspace/schema, export services/api/openapi.json, regenerate @workspace/sdk
   pnpm dev            # Run Next.js web app and API in dev mode
   pnpm lint           # Lint all workspace packages
   pnpm build          # Build packages, API, and Next.js app
   pnpm typecheck      # Run TypeScript checks across workspaces
   ```

5. Adding UI components to `packages/ui`:

   ```bash
   pnpm dlx shadcn@latest add <component> -c apps/web
   ```

## Deployment

- **Live Public URL (`glashus-web`):** `https://glashus-web-311338441224.us-central1.run.app`
- **API URL (`glashus-api`):** `https://glashus-api-311338441224.us-central1.run.app`
- **Infrastructure (`infra/`):** Provision buckets, Firestore, KMS, IAM, and Artifact Registry with Terraform (`cd infra && terraform init && terraform apply`).
- **Cloud Run & Cloud Functions (`us-central1`, `glashus-dev`):**
  1. `glashus-preview` (`services/preview/Dockerfile`, Cloud Run, private, `roles/run.invoker` for `glashus-api`)
  2. `glashus-scanner` (`services/scanner/Dockerfile`, Cloud Run `--args=serve`, wired to Eventarc trigger `glashus-scanner-quarantine` on `glashus-dev-quarantine`)
  3. `delivery-cleanup` (`services/functions`, **Cloud Function 2nd gen** `--entry-point=deliveryCleanup`, invoked by Cloud Tasks queue `delivery-cleanup`)
  4. `glashus-api` (`services/api/Dockerfile` via `services/api/cloudbuild.yaml`, Cloud Run)
  5. `glashus-web` (`apps/web/Dockerfile` with `NEXT_PUBLIC_*` build args, Cloud Run `--allow-unauthenticated`)

### Automatic deployment

A push to `main` runs lint, typecheck, tests and build (`.github/workflows/ci.yml`). If they pass, GitHub Actions deploys `glashus-api`, `glashus-web` and the `delivery-cleanup` function. It signs in with Workload Identity Federation, so no service account key is stored in GitHub.

The workflow needs the repository secrets `WIF_PROVIDER` and `WIF_SERVICE_ACCOUNT`, and the repository variables `NEXT_PUBLIC_*` (see `apps/web/.env.example`).

`glashus-scanner` and `glashus-preview` are deployed by hand, using their Dockerfiles from the repository root.

## Monthly Cost Estimate (`glashus-dev`, Free-Tier Optimized)

| Service | Idle / Student Demo Usage | Estimated Monthly Cost | Notes |
|---|---|---|---|
| **Cloud Run** (`web`, `api`, `scanner`, `preview`, `delivery-cleanup`) | `minScale = 0`, <180k vCPU-s & 360k GiB-s/mo | **$0.00** | Scales to zero when idle; covered by Always Free tier. |
| **Cloud Storage** (`quarantine`, `clean`, `delivery`, `clamav-db`) | <5 GB-months in `us-central1` | **$0.00** | Covered by 5 GB Always Free tier; 1-day lifecycle rules on `quarantine` & `delivery`. |
| **Cloud Firestore & Firebase Auth** | <50k reads/day, <20k writes/day, <1 GB | **$0.00** | Covered by Spark/Free tier limits. |
| **Cloud Tasks & Eventarc** | <1M tasks / <5M events/mo | **$0.00** | Covered by monthly free tiers. |
| **Artifact Registry** (`glashus`) | ≤500 MB (after pruning untagged digests) | **$0.00** | 0.5 GB/month free tier; `$0.10/GB-mo` above 0.5 GB. |
| **Cloud KMS** (`master-kek`) | 1 active symmetric key version | **$0.06** | `$0.06/month` per active key version (no free tier). |
| **Cloud DLP & Cloud Monitoring** | Light demo scans + 1 uptime alert | **~$0.00–$0.50** | Pay-per-GB inspected (DLP); basic Monitoring metrics/uptime are free. |
| **Total** | | **~$0.06–$0.56 / month** | Delete `glashus-dev` resources after grading to return to `$0.00`. |

### Projected Cost at 1,000 Active Users (`us-central1`)

Assumptions: 1,000 active users, 1 GB storage/user (1 TB total), 50 uploads/user/month (2.5 GB text inspected by DLP), and 1 GB download egress/user/month (1 TB egress).

| Service | Assumed Monthly Usage (1,000 Users) | Estimated Cost / Month |
|---|---|---|
| **Cloud Storage** (`clean`, `quarantine`, `delivery`, `clamav-db`) | ~1,002 GB Standard (`$0.020/GB` after 5 GB free) | **~$19.94** |
| **Cloud Run** (`web`, `api`, `scanner`, `preview`) | ~1M requests, ~100k vCPU-s | **$0.00 – $5.00** |
| **Cloud Functions 2nd Gen** (`delivery-cleanup`) | ~500k invocations (< 2M/mo free tier) | **$0.00** |
| **Cloud Tasks & Eventarc** | ~500k tasks + ~50k events (within free tiers) | **$0.00** |
| **Firestore** | ~3M reads (~1.5M above 50k/day free), ~300k writes | **~$0.90** |
| **Cloud DLP** | ~2.5 GB/mo text files inspected | **~$2.50 – $7.50** |
| **Cloud KMS** (`master-kek`) | 1 active key (`$0.06`) + ~550k crypto ops (`$0.03/10k`) | **~$1.71** |
| **Firebase Authentication** | 1,000 MAU (< 50,000 MAU free tier) | **$0.00** |
| **Network Egress (Downloads)** | 1 TB outbound to internet (~`$0.12/GB` after free tier) | **~$108.00 – $120.00** |
| **Total (excluding heavy egress)** | | **~$25 – $35 / month** *(`~$0.03/user`)* |
| **Total (including 1 TB egress)** | | **~$133 – $155 / month** *(`~$0.14/user`)* |
