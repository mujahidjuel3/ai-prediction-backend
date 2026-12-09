# Academic Sentinel — Azure production deployment (H3)

This document describes GitHub Actions → Azure App Service deployment for the NestJS API and FastAPI ML service. It does **not** store or print secrets.

## Workflows

| Workflow | Purpose | Triggers |
|----------|---------|----------|
| `.github/workflows/deploy-backend-ghcr.yml` | Build/push API image to GHCR only | push `main`/`master` (path-filtered) |
| `.github/workflows/deploy-ml-ghcr.yml` | Test + smoke + push ML image to GHCR only | push `main`/`master` (path-filtered) |
| `.github/workflows/deploy-azure-api.yml` | GHCR publish → Prisma migrate → Azure deploy → health smoke | `workflow_dispatch` or push to **`main`** only |
| `.github/workflows/deploy-azure-ml.yml` | Test/smoke/GHCR → Azure deploy to **existing** ML app → health smoke | `workflow_dispatch` or push to **`main`** only |

Production Azure jobs use the GitHub Environment named **`production`**. Configure required reviewers on that environment so unreviewed runs cannot apply production changes. Feature branches never trigger Azure deploy workflows (branch filter is `main` / `workflow_dispatch` only).

## Fixed Azure targets (API)

- Resource group: `rg-academic-sentinel`
- App Service: `academic-sentinel-api`

## ML target (do not invent)

There is **no** hard-coded ML App Service name in this repository (runtime config historically referenced a private URL such as `http://ml.internal:8000`).

Set GitHub Actions variables to your **existing** Azure ML host:

| Variable | Required | Meaning |
|----------|----------|---------|
| `AZURE_ML_WEBAPP_NAME` | Yes (ML deploy) | Existing Azure App Service name for ML |
| `ML_HEALTHCHECK_BASE_URL` | Yes (ML deploy) | Base URL used for `/health/live` and `/health/ready` after deploy |
| `API_HEALTHCHECK_BASE_URL` | Yes (API deploy) | Public HTTPS API origin (for example `https://api.academicsentinel.live`) |

If `AZURE_ML_WEBAPP_NAME` is unset, the ML Azure deploy job fails closed and does not invent a host name.

## Required GitHub secrets (names only)

Configure on the repository or the `production` environment (preferred for production values):

| Secret | Used by |
|--------|---------|
| `AZURE_CLIENT_ID` | OIDC login |
| `AZURE_TENANT_ID` | OIDC login |
| `AZURE_SUBSCRIPTION_ID` | OIDC login |
| `DATABASE_URL` | Prisma migrate deploy (API workflow only) |
| `DIRECT_URL` | Prisma migrate deploy (API workflow only) |

Application runtime secrets (`JWT_ACCESS_SECRET`, `ML_SERVICE_TOKEN`, email provider keys, etc.) stay in **Azure App Service application settings / Key Vault references**. Do not put them in workflow logs or commit them to git.

## Required GitHub variables

| Variable | Used by |
|----------|---------|
| `API_HEALTHCHECK_BASE_URL` | API post-deploy smoke |
| `AZURE_ML_WEBAPP_NAME` | ML Azure deploy target (existing) |
| `ML_HEALTHCHECK_BASE_URL` | ML post-deploy smoke |

## Azure AD app + OIDC role assignments

1. Create an Entra ID App Registration for GitHub Actions.
2. Add a federated credential:
   - Issuer: `https://token.actions.githubusercontent.com`
   - Subject examples:
     - `repo:<ORG>/<REPO>:environment:production`
     - optionally `repo:<ORG>/<REPO>:ref:refs/heads/main`
3. Assign the service principal least-privilege roles on `rg-academic-sentinel`, typically:
   - `Website Contributor` (or `Contributor` scoped to the resource group) for App Service container updates
   - No subscription-wide Owner
4. Ensure each App Service can pull from GHCR (managed identity or registry credentials configured in Azure). The workflow updates the image reference; registry auth for pull is an Azure configuration concern.
5. Keep `DATABASE_URL` / `DIRECT_URL` out of workflow step summaries; migrate uses env injection only.

## Release flow (API)

1. Build and push `ghcr.io/<owner>/academic-sentinel-api:<git-sha>`.
2. GitHub Environment `production` approval gate.
3. `npx prisma migrate deploy` with `DATABASE_URL` + `DIRECT_URL` (failure aborts deploy).
4. `azure/webapps-deploy` to `academic-sentinel-api` in `rg-academic-sentinel`.
5. Smoke `GET {API_HEALTHCHECK_BASE_URL}/api/v1/health/live` and `/api/v1/health/ready`.

## Release flow (ML)

1. Pytest + local container smoke (synthetic labels only).
2. Push `ghcr.io/<owner>/academic-sentinel-ml:<git-sha>`.
3. Environment `production` approval gate.
4. Deploy to `vars.AZURE_ML_WEBAPP_NAME` in `rg-academic-sentinel`.
5. Smoke `{ML_HEALTHCHECK_BASE_URL}/health/live` and `/health/ready`.

## Safety rules

- No production deploy from feature branches via these Azure workflows.
- No `prisma migrate reset` in CI/CD.
- Never echo secret values; redact connection strings if adding debug output.
- Do not enable university ML prediction gates in App Settings unless institutionally approved (`ML_MODEL_ACTIVATION_APPROVED`, etc.).
