# Glashus

> Drive shows you your files. Glashus shows who can see them.

Glashus is an exposure-aware personal cloud drive built on Google Cloud and Firebase. Uploads land in a private quarantine bucket, pass through malware and PII/secret scanning before entering encrypted storage, and surface sharing links, exposure scores, and consented AI access in one place.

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
- `services/scanner`, `services/jobs` — ClamAV + DLP scanner container and scheduled version-cleanup job (`services/preview` planned)
- `infra/` — Terraform configuration for GCP APIs, storage, Firestore, KMS, IAM, and Artifact Registry
- `firestore.rules`, `firestore.indexes.json`, `firebase.json`, `.firebaserc` — Firebase Auth & Firestore security config

## Dev Environment (`glashus-dev`)

Provisioned in `us-central1`:

- **Project:** `glashus-dev` (Billing enabled; 15 GCP/Firebase APIs active)
- **Storage:** Private buckets `glashus-dev-quarantine` and `glashus-dev-clean` (UBLA, Public Access Prevention enforced, CSEK restricted, 7-day soft delete, lifecycle cleanup rules, local dev CORS)
- **Firestore:** `(default)` Native Standard database in `us-central1` with owner-only read rules and client writes denied (`firestore.rules`)
- **Cloud KMS:** Key ring `glashus-dev` and symmetric software key `master-kek`
- **IAM:** Least-privilege service accounts `glashus-api` and `glashus-scanner` (no human IAM bindings on `master-kek`)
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

A push to `main` runs CI. If it passes, GitHub Actions builds `api`, `scanner`, `preview` and `web` and deploys them to Cloud Run (`.github/workflows/ci.yml`). It signs in with Workload Identity Federation, so no key is stored in GitHub. One-time setup: `bash scripts/setup-github-deploy.sh`.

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
- **Web (`apps/web`):** Deployed to Vercel (`NEXT_PUBLIC_API_URL=https://glashus-api-ltvmbprniq-uc.a.run.app`).
- **Scanner (`services/scanner`):** Build with `docker build -f services/scanner/Dockerfile -t glashus-scanner .` and run with `CLAMAV_DB_BUCKET=glashus-dev-clamav-db`.
