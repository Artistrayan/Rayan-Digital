# Production deployment: Cloudflare Workers

This deployment target runs the existing Express API through Cloudflare's Node HTTP bridge and serves the Vite production build from Workers static assets. It is not a frontend-only preview.

## Runtime architecture

- Web UI: Vite build in `dist/`, served as Workers static assets.
- API: existing Express routers, mounted under `/api/v1`, served by `apps/worker/index.ts`.
- PostgreSQL: existing Neon PostgreSQL database through a Cloudflare Hyperdrive binding named `HYPERDRIVE`.
- Product files: Cloudflare R2 through the existing S3-compatible storage adapter.
- Background processing: BullMQ workers are not started by the Workers entrypoint. Any feature that depends on BullMQ must be migrated to Cloudflare Queues before it is considered operational on this target.
- Malware scanning: ClamAV TCP access must be verified separately in the Workers runtime before enabling mandatory scanning.

## Required Cloudflare setup

1. Create a Workers project in the Cloudflare dashboard and connect the GitHub repository `Artistrayan/Rayan-Digital`, branch `main`.
2. Create a Hyperdrive configuration pointing to the existing Neon PostgreSQL database. Use Neon's direct (non-pooled) connection string for Hyperdrive: in Neon's connection dialog, turn off Connection pooling. Hyperdrive provides its own pooling. Do not commit the connection string.
3. Confirm the `HYPERDRIVE` binding in `wrangler.jsonc` points to the Hyperdrive configuration connected to the intended Neon project.
4. Create an R2 bucket for private product assets and configure its S3 API credentials as Worker secrets/variables:
   - `S3_ENDPOINT` (required; use the account-specific R2 S3 API endpoint)
   - `S3_REGION=auto`
   - `S3_BUCKET`
   - `S3_ACCESS_KEY_ID`
   - `S3_SECRET_ACCESS_KEY`
5. Configure these production variables/secrets in the Worker dashboard:
   - `APP_URL` (required; the exact public `https://` workers.dev or custom-domain URL)
   - `SESSION_SECRET` (at least 32 characters)
   - `ENCRYPTION_KEY` (at least 32 characters and different from SESSION_SECRET)
   - `PLATFORM_ADMIN_EMAIL` and `ADMIN_BOOTSTRAP_PASSCODE` only during the controlled first-admin bootstrap.
7. Add optional integrations only when real credentials are available: payment gateway, SMTP, SMS and malware scanner.

## Initialize the production Neon schema

The CI database is disposable and is not the production Neon database. Before serving real API traffic:

1. In GitHub repository Settings → Secrets and variables → Actions, add the secret `PRODUCTION_SQL_DATABASE_URL` using Neon's direct (non-pooled) PostgreSQL connection URL. Do not paste it into chat, source files, or build logs.
2. Open Actions → **Migrate Production Neon Database** → Run workflow on `main`.
3. Confirm both schema synchronization and the versioned migration step complete successfully. This workflow deliberately does not seed demo products or preview catalog data.

The Hyperdrive configuration should point to the same Neon database using its direct origin URL. Hyperdrive provides the connection pooling.

## Build and deployment

Build command: `npm ci && npm run build`

Deploy command: `npx wrangler deploy`

The GitHub deployment must not run until the Hyperdrive ID and required secrets are configured. Never put Neon connection strings, R2 keys, session secrets, encryption keys, payment credentials, or bootstrap passcodes in Git.

## Production readiness gates

The Workers entrypoint is infrastructure scaffolding, not proof of a completed deployment. Before enabling public commerce, validate:

- Worker startup and API health endpoint, including a real request after production secrets are configured.
- Scheduled unpaid-order expiry through the five-minute Cron Trigger.
- Scheduled unpaid-order expiry through the five-minute Cron Trigger.
- PostgreSQL connectivity and schema migration against the Neon database.
- Session creation, cookie persistence, CSRF protection and login/logout.
- R2 upload, private object retrieval, signed download URLs and deletion.
- Every queue-backed workflow after its Cloudflare Queues migration; the legacy BullMQ workers do not run in this Worker.
- Rate limiting across isolates (the current in-memory fallback is not a distributed production limiter).
- Real payment-provider callbacks and idempotent verification.
- Email verification and password-reset delivery.
- Security tests and the full PostgreSQL integration suite.

Do not seed demo products or create a public admin account as part of deployment. Use the existing controlled bootstrap process.
