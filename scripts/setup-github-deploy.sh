#!/usr/bin/env bash
# One-time setup so GitHub Actions can deploy to Cloud Run without saved keys.
# Run once from the repository root, as an owner of the Google Cloud project:
#   bash scripts/setup-github-deploy.sh
set -euo pipefail

PROJECT=glashus-dev
REGION=us-central1
REPO=a-elhaag/glashus
NUMBER=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
DEPLOYER=github-deployer@$PROJECT.iam.gserviceaccount.com
MINIMAL=glashus-minimal@$PROJECT.iam.gserviceaccount.com

gcloud services enable iamcredentials.googleapis.com sts.googleapis.com --project "$PROJECT"

# web and preview call no Google API, so they run with no permissions at all.
# (The default account they use today has the Editor role.)
gcloud iam service-accounts create glashus-minimal --project "$PROJECT" \
  --display-name="Runtime without permissions (web, preview)"
gcloud iam service-accounts create github-deployer --project "$PROJECT" \
  --display-name="GitHub Actions deploy"

# Only workflows running on main of this repository can sign in.
gcloud iam workload-identity-pools create github --project "$PROJECT" \
  --location=global --display-name="GitHub Actions"
gcloud iam workload-identity-pools providers create-oidc glashus-repo \
  --project "$PROJECT" --location=global --workload-identity-pool=github \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
  --attribute-condition="assertion.repository=='$REPO' && assertion.ref=='refs/heads/main'"

# A new service account can take a moment to be usable.
sleep 20

gcloud iam service-accounts add-iam-policy-binding "$DEPLOYER" --project "$PROJECT" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$NUMBER/locations/global/workloadIdentityPools/github/attribute.repository/$REPO"
gcloud artifacts repositories add-iam-policy-binding glashus --project "$PROJECT" \
  --location="$REGION" --role=roles/artifactregistry.writer \
  --member="serviceAccount:$DEPLOYER"

for service in web preview; do
  gcloud run services update "glashus-$service" --project "$PROJECT" \
    --region="$REGION" --service-account="$MINIMAL"
done

# Deploy rights on these four services only.
for service in api web scanner preview; do
  gcloud run services add-iam-policy-binding "glashus-$service" --project "$PROJECT" \
    --region="$REGION" --role=roles/run.developer --member="serviceAccount:$DEPLOYER"
done
for account in "glashus-api@$PROJECT.iam.gserviceaccount.com" \
  "glashus-scanner@$PROJECT.iam.gserviceaccount.com" "$MINIMAL"; do
  gcloud iam service-accounts add-iam-policy-binding "$account" --project "$PROJECT" \
    --role=roles/iam.serviceAccountUser --member="serviceAccount:$DEPLOYER"
done

# Public web settings (they ship inside the browser bundle) for the web build.
grep '^NEXT_PUBLIC_' apps/web/.env.local | while IFS='=' read -r name value; do
  value=${value%\"}
  gh variable set "$name" --repo "$REPO" --body "${value#\"}"
done

# Setting this switches the deploy job on.
gh variable set GCP_WIF_PROVIDER --repo "$REPO" \
  --body "projects/$NUMBER/locations/global/workloadIdentityPools/github/providers/glashus-repo"

echo "Done. Push to main, or re-run the last CI run, to deploy."
