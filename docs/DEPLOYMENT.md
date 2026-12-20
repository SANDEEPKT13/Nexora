# NEXORA 2.0 — Docker & CI/CD Guide (Module 11E)

## 1. Local Full-Stack Startup (Docker Compose)

```powershell
# 1. Create runtime environment file (never commit .env)
Copy-Item .env.compose.example .env
# Edit .env and set strong random values for JWT_ACCESS_SECRET and INTERNAL_SERVICE_SECRET

# 2. Build and start all 6 services
docker compose up --build

# 3. Check container health
docker compose ps

# 4. Stop stack (preserves named volumes)
docker compose down
```

### Exposed vs Private Services
- **Exposed to host/browser:**
  - `client` — `http://localhost:8080` (non-root `nginx-unprivileged`, SPA + security headers, `/healthz`)
  - `server` — `http://localhost:5000` (non-root `nexora` user, `/api/health`)
- **Private (`nexora-internal` network only — zero host ports):**
  - `ai-service` (FastAPI on `:8000`, non-root `nexora`, `/health`)
  - `worker` (reuses `server` image with `node src/worker.js`)
  - `mongodb` (`mongo:7` with named volume `mongo_data`)
  - `redis` (`redis:7-alpine` with AOF persistence `redis_data`)

> **Production note:** In production, terminate TLS in front of `client` and `server` (e.g., reverse proxy/ingress), set `COOKIE_SECURE=true`, switch `STORAGE_DRIVER=s3` with a private bucket, and supply secrets from a managed secrets store (never bake credentials into Docker images).

## 2. GitHub Actions Workflows

- **[.github/workflows/ci.yml](../.github/workflows/ci.yml)** (runs on PRs & pushes to `main`, **no auto-deploy / no image push**):
  - `client`: `npm ci`, `npm audit --omit=dev`, `npm run build`
  - `server`: `mongo:7` service container, `npm ci`, `npm audit --omit=dev`, syntax check (`server.js`/`worker.js`), `npm test`
  - `ai-service`: `pip install -r requirements-dev.txt`, `pytest -v`, offline deterministic eval regression check (`--fail-on-regression`)
  - `secret-scan`: blocks accidental Groq/AWS keys and unsafe DOM sinks
  - `docker-build`: validates builds for `client`, `server` (shared with `worker`), and `ai-service`
- **[.github/workflows/eval-live.yml](../.github/workflows/eval-live.yml)** (`workflow_dispatch` manual trigger only):
  - Opt-in paid Groq LLM evaluations using repository secret `GROQ_API_KEY`; uploads JSON/Markdown reports as workflow artifacts.
