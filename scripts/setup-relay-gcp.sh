#!/usr/bin/env bash
# One-time Google Cloud setup for the tzivoshashem.com relay (apps/relay, docs/RELAY.md).
#
# Run it in Cloud Shell (https://shell.cloud.google.com) as a project Owner:
#
#   PROJECT_ID=my-project GITHUB_REPO=yringler/tzivoshashem2.0 bash scripts/setup-relay-gcp.sh
#
# It is idempotent: re-running it changes nothing that is already in place. It creates:
#   - the APIs Cloud Run source deploys need;
#   - Secret Manager secret `th-relay-key`, empty: the "Deploy relay" workflow generates the shared key into it on its
#     first run (and on rotate_key), so the key never exists anywhere else but in the two Workers' secrets;
#   - `th-relay-runtime`, the identity the relay runs as: it can read `th-relay-key` and nothing else;
#   - `th-relay-deploy`, the identity GitHub Actions deploys as (minimal roles for a source deploy, see below);
#   - a Workload Identity Federation pool + GitHub OIDC provider that only accepts tokens from GITHUB_REPO on main;
#   - a $5/month budget alert, if a billing account can be detected and you may create budgets on it.
# Then it prints the four GitHub variables to set.
#
# Required roles for a source deploy (gcloud run deploy --source), per
#   https://cloud.google.com/run/docs/deploying-source-code#required_roles
# deployer: Cloud Run Source Developer (roles/run.sourceDeveloper) + Service Usage Consumer
#   (roles/serviceusage.serviceUsageConsumer) on the project, and Service Account User (roles/iam.serviceAccountUser)
#   on the service's runtime identity. run.sourceDeveloper already contains what the narrower roles in older guides
#   (run.admin, cloudbuild.builds.editor, artifactregistry.admin, storage.admin) were granted for: cloudbuild.builds.create,
#   artifactregistry.repositories.create (the `cloud-run-source-deploy` repo is created on the first deploy),
#   storage.buckets.create / storage.objects.create (the `<project>_cloudbuild` source bucket), run.services.create/update.
#   Role contents: https://cloud.google.com/run/docs/reference/iam/roles
# One permission the deploy needs is NOT in run.sourceDeveloper, so it goes in a one-permission custom role
# (thRelayDeployExtras): run.services.setIamPolicy, because `--allow-unauthenticated` grants roles/run.invoker to
# allUsers on th-relay. (Workers have no Google identity; the relay authenticates them itself: only a request sealed
# with the shared key decrypts.)
# On the secret `th-relay-key` only, the deploy SA gets: secretVersionAdder (generate/rotate the key), secretAccessor
# (read it to push it to the Workers) and viewer (list versions, to see whether a key exists; no access to values).
# Cloud Build's own identity: in projects created after May/June 2024 Cloud Build runs builds as the Compute Engine
#   default service account (not the legacy <number>@cloudbuild.gserviceaccount.com), and orgs created after
#   May 3, 2024 no longer auto-grant it Editor. The Cloud Run docs say to grant it Cloud Run Builder (roles/run.builder),
#   and whoever submits a build needs iam.serviceAccounts.actAs on it, so th-relay-deploy gets
#   roles/iam.serviceAccountUser on that one service account (not project-wide).
#   https://cloud.google.com/build/docs/cloud-build-service-account-updates
set -euo pipefail

: "${PROJECT_ID:?Set PROJECT_ID, e.g. PROJECT_ID=my-project bash scripts/setup-relay-gcp.sh}"
GITHUB_REPO="${GITHUB_REPO:-yringler/tzivoshashem2.0}"
REGION="us-east4"
SECRET_NAME="th-relay-key"
RUNTIME_SA_NAME="th-relay-runtime"
DEPLOY_SA_NAME="th-relay-deploy"
POOL_ID="github"
PROVIDER_ID="github-oidc"
CUSTOM_ROLE_ID="thRelayDeployExtras"
BUDGET_NAME="th-relay budget"
BUDGET_AMOUNT="5USD"

RUNTIME_SA="${RUNTIME_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
DEPLOY_SA="${DEPLOY_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"

step() { printf '\n==> %s\n' "$*"; }

gcloud config set project "$PROJECT_ID" >/dev/null
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"

# ---------------------------------------------------------------------------------------------------------------------
step "Enabling APIs (takes a minute the first time)"
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  secretmanager.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  sts.googleapis.com \
  cloudresourcemanager.googleapis.com \
  billingbudgets.googleapis.com
# cloudresourcemanager: needed by `gcloud projects add-iam-policy-binding`; billingbudgets: for the budget below.

# ---------------------------------------------------------------------------------------------------------------------
step "Secret ${SECRET_NAME} (no value: the Deploy relay workflow generates the key into it)"
if ! gcloud secrets describe "$SECRET_NAME" >/dev/null 2>&1; then
  gcloud secrets create "$SECRET_NAME" --replication-policy=automatic
fi

# ---------------------------------------------------------------------------------------------------------------------
step "Service accounts"
ensure_sa() {
  local name="$1" display="$2"
  if ! gcloud iam service-accounts describe "${name}@${PROJECT_ID}.iam.gserviceaccount.com" >/dev/null 2>&1; then
    gcloud iam service-accounts create "$name" --display-name="$display"
    sleep 5 # a new service account takes a few seconds before IAM bindings accept it
  fi
}
ensure_sa "$RUNTIME_SA_NAME" "th-relay Cloud Run runtime (reads th-relay-key only)"
ensure_sa "$DEPLOY_SA_NAME" "th-relay deployer (GitHub Actions via Workload Identity Federation)"

# Runtime SA: no project roles at all. Only: read this one secret.
gcloud secrets add-iam-policy-binding "$SECRET_NAME" \
  --member="serviceAccount:${RUNTIME_SA}" --role=roles/secretmanager.secretAccessor --condition=None >/dev/null

# ---------------------------------------------------------------------------------------------------------------------
step "Deploy SA roles"
project_role() {
  gcloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member="serviceAccount:${DEPLOY_SA}" --role="$1" --condition=None >/dev/null
  echo "  project: $1"
}
project_role roles/run.sourceDeveloper
project_role roles/serviceusage.serviceUsageConsumer

if ! gcloud iam roles describe "$CUSTOM_ROLE_ID" --project="$PROJECT_ID" >/dev/null 2>&1; then
  gcloud iam roles create "$CUSTOM_ROLE_ID" --project="$PROJECT_ID" \
    --title="th-relay deploy extras" \
    --description="Make th-relay public (--allow-unauthenticated)" \
    --permissions=run.services.setIamPolicy --stage=GA >/dev/null
else
  # Re-running restores the permission list if it was edited (and undeletes a deleted role).
  gcloud iam roles undelete "$CUSTOM_ROLE_ID" --project="$PROJECT_ID" >/dev/null 2>&1 || true
  gcloud iam roles update "$CUSTOM_ROLE_ID" --project="$PROJECT_ID" \
    --permissions=run.services.setIamPolicy --quiet >/dev/null
fi
project_role "projects/${PROJECT_ID}/roles/${CUSTOM_ROLE_ID}"

# Act as the runtime SA (--service-account=th-relay-runtime) - on that SA only.
gcloud iam service-accounts add-iam-policy-binding "$RUNTIME_SA" \
  --member="serviceAccount:${DEPLOY_SA}" --role=roles/iam.serviceAccountUser --condition=None >/dev/null
echo "  ${RUNTIME_SA_NAME}: roles/iam.serviceAccountUser"

# The shared key, this secret only: list versions (viewer), add a version (secretVersionAdder), read it (secretAccessor).
for role in roles/secretmanager.viewer roles/secretmanager.secretVersionAdder roles/secretmanager.secretAccessor; do
  gcloud secrets add-iam-policy-binding "$SECRET_NAME" \
    --member="serviceAccount:${DEPLOY_SA}" --role="$role" --condition=None >/dev/null
  echo "  ${SECRET_NAME}: $role"
done

# ---------------------------------------------------------------------------------------------------------------------
step "Cloud Build service account"
BUILD_SA="$(gcloud builds get-default-service-account --format='value(serviceAccountEmail)' 2>/dev/null || true)"
BUILD_SA="${BUILD_SA#projects/*/serviceAccounts/}"
if [ -z "$BUILD_SA" ]; then
  BUILD_SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
  echo "  Could not read Cloud Build's default service account; assuming ${BUILD_SA}"
fi
echo "  Cloud Build builds as: ${BUILD_SA}"
if gcloud iam service-accounts describe "$BUILD_SA" >/dev/null 2>&1; then
  gcloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member="serviceAccount:${BUILD_SA}" --role=roles/run.builder --condition=None >/dev/null
  echo "  project: roles/run.builder -> ${BUILD_SA}"
  gcloud iam service-accounts add-iam-policy-binding "$BUILD_SA" \
    --member="serviceAccount:${DEPLOY_SA}" --role=roles/iam.serviceAccountUser --condition=None >/dev/null
  echo "  ${BUILD_SA}: roles/iam.serviceAccountUser -> ${DEPLOY_SA_NAME}"
else
  # The legacy Cloud Build SA (<number>@cloudbuild.gserviceaccount.com) is a Google-managed agent, not a describable
  # user SA, and already has the roles it needs. If the Compute Engine default SA is the build SA but does not exist
  # (Compute Engine API never enabled), enable compute.googleapis.com and re-run this script.
  echo "  ${BUILD_SA} is not a service account in this project; skipped (see the comment in this script)"
fi

# ---------------------------------------------------------------------------------------------------------------------
step "Workload Identity Federation for GitHub Actions (${GITHUB_REPO}, refs/heads/main only)"
if ! gcloud iam workload-identity-pools describe "$POOL_ID" --location=global >/dev/null 2>&1; then
  gcloud iam workload-identity-pools create "$POOL_ID" --location=global --display-name="GitHub Actions"
fi
# Tokens from any other repository, or from any branch but main, are rejected by the provider itself.
CONDITION="assertion.repository == '${GITHUB_REPO}' && assertion.ref == 'refs/heads/main'"
MAPPING="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.repository_id=assertion.repository_id,attribute.ref=assertion.ref"
if ! gcloud iam workload-identity-pools providers describe "$PROVIDER_ID" \
  --location=global --workload-identity-pool="$POOL_ID" >/dev/null 2>&1; then
  gcloud iam workload-identity-pools providers create-oidc "$PROVIDER_ID" \
    --location=global --workload-identity-pool="$POOL_ID" --display-name="GitHub OIDC" \
    --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="$MAPPING" --attribute-condition="$CONDITION"
else
  gcloud iam workload-identity-pools providers update-oidc "$PROVIDER_ID" \
    --location=global --workload-identity-pool="$POOL_ID" \
    --attribute-mapping="$MAPPING" --attribute-condition="$CONDITION" >/dev/null
fi
POOL_NAME="projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/${POOL_ID}"
WIF_PROVIDER="${POOL_NAME}/providers/${PROVIDER_ID}"
# A pool created moments ago can take a minute or two to propagate; until then this binding fails with
# PERMISSION_DENIED "(or it may not exist)". Retry for up to ~3 minutes before giving up.
for attempt in 1 2 3 4 5 6 7 8 9 10 11 12; do
  if gcloud iam service-accounts add-iam-policy-binding "$DEPLOY_SA" \
    --member="principalSet://iam.googleapis.com/${POOL_NAME}/attribute.repository/${GITHUB_REPO}" \
    --role=roles/iam.workloadIdentityUser --condition=None >/dev/null 2>"${TMPDIR:-/tmp}/th-relay-wif.err"; then
    break
  fi
  if [ "$attempt" = 12 ]; then cat "${TMPDIR:-/tmp}/th-relay-wif.err" >&2; exit 1; fi
  echo "  waiting for the new identity pool to propagate (attempt ${attempt}/12)..."
  sleep 15
done
echo "  ${DEPLOY_SA_NAME}: roles/iam.workloadIdentityUser -> ${GITHUB_REPO}"

# ---------------------------------------------------------------------------------------------------------------------
step "Budget alert (${BUDGET_AMOUNT}/month, emails billing admins at 50%, 90%, 100%)"
BILLING_ACCOUNT="$(gcloud billing projects describe "$PROJECT_ID" --format='value(billingAccountName)' 2>/dev/null || true)"
BILLING_ACCOUNT="${BILLING_ACCOUNT#billingAccounts/}"
if [ -z "$BILLING_ACCOUNT" ]; then
  cat <<EOF
  No billing account is linked to ${PROJECT_ID} (or you cannot see it). Cloud Run needs billing enabled even inside
  the free tier. Link one, then create the alert by hand: Console -> Billing -> Budgets & alerts -> Create budget,
  scope: project ${PROJECT_ID}, amount \$5, thresholds 50% / 90% / 100%. Or re-run this script.
EOF
elif gcloud billing budgets list --billing-account="$BILLING_ACCOUNT" --format='value(displayName)' 2>/dev/null \
  | grep -qxF "$BUDGET_NAME"; then
  echo "  Budget '${BUDGET_NAME}' already exists on billing account ${BILLING_ACCOUNT}"
elif gcloud billing budgets create --billing-account="$BILLING_ACCOUNT" --display-name="$BUDGET_NAME" \
  --budget-amount="$BUDGET_AMOUNT" --filter-projects="projects/${PROJECT_ID}" \
  --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0 >/dev/null; then
  echo "  Created budget '${BUDGET_NAME}' on billing account ${BILLING_ACCOUNT}"
else
  cat <<EOF
  Could not create the budget (creating budgets needs Billing Account Administrator or Billing Account Costs Manager
  on ${BILLING_ACCOUNT}). Create it by hand: Console -> Billing -> Budgets & alerts -> Create budget,
  scope: project ${PROJECT_ID}, amount \$5, thresholds 50% / 90% / 100%.
EOF
fi

# ---------------------------------------------------------------------------------------------------------------------
cat <<EOF

==> Done. Set these GitHub repository variables (Settings -> Secrets and variables -> Actions -> Variables), or:

gh variable set GCP_PROJECT_ID   --repo ${GITHUB_REPO} --body '${PROJECT_ID}'
gh variable set GCP_WIF_PROVIDER --repo ${GITHUB_REPO} --body '${WIF_PROVIDER}'
gh variable set GCP_DEPLOY_SA    --repo ${GITHUB_REPO} --body '${DEPLOY_SA}'
gh variable set GCP_RUNTIME_SA   --repo ${GITHUB_REPO} --body '${RUNTIME_SA}'

Next: run the "Deploy relay" workflow (Actions tab). It generates the key and gives both Workers the URL and key.
The relay is deployed to region ${REGION} as service th-relay.
EOF
