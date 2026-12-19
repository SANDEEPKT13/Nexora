# Module 1 Plan — Monorepo Skeleton, Environment Validation & Configuration Boundaries

- **Status:** Draft — awaiting approval before creating files or installing dependencies.
- **Goal:** Establish three cleanly separated, independently runnable service skeletons (`client/`, `server/`, `ai-service/`) with strict, fail-fast environment validation and clear configuration boundaries.

---

## 1. Scope & Explicit Non-Goals

### In Scope
- Root `.gitignore` (already created at project root — verify rules cover Module 1 tooling).
- Minimal runnable `client/` (React + JavaScript + Tailwind CSS + Vite) with validated public `VITE_*` config and a basic status/health-check view.
- Minimal runnable `server/` (Node.js + Express) with `app.js` / `index.js` separation, fail-fast environment validation, JSON error handler, CORS allowlist from config, and `GET /api/health` (plus a read-only readiness placeholder shape).
- Minimal runnable `ai-service/` (Python + FastAPI) with Pydantic `BaseSettings` fail-fast validation, structured error handling, and `GET /health` returning service metadata (no secrets).
- Committed `.env.example` templates in `client/`, `server/`, and `ai-service/` with placeholder values only.
- Clear explanation of how config boundaries prevent secret leakage (especially why `VITE_*` variables are **never** secret).

### Explicitly Out of Scope (Do Not Build Yet)
- MongoDB connection logic or Mongoose models (Module 2 — Module 1 only validates that `MONGODB_URI` is properly formatted when required, or leaves it ready as validated optional/required config; see Decision #4 below).
- Auth, JWT signing, cookies, users, or room models (Module 2).
- Socket.io server/client (Module 3).
- WebRTC or STUN/TURN logic (Module 4).
- File upload routes or storage drivers (Module 5).
- LangChain, LangGraph, or Groq SDK calls (Modules 6–7).
- Redis, BullMQ, Docker, or vector DB (Module 11 / when justified).

---

## 2. Files to Create in Module 1

```text
nexora/
├── .gitignore
├── client/
│   ├── .env.example
│   ├── package.json
│   ├── index.html
│   ├── vite.config.js
│   └── src/
│       ├── main.jsx
│       ├── App.jsx                   # Minimal shell showing app name + server health ping
│       ├── index.css                 # Tailwind CSS entry
│       └── config/
│           └── env.js                # Validates VITE_* vars and freezes public config object
├── server/
│   ├── .env.example
│   ├── package.json
│   └── src/
│       ├── index.js                  # Loads validated env, starts HTTP server, graceful shutdown
│       ├── app.js                    # Express app factory (security headers, CORS, routes, errors)
│       ├── config/
│       │   ├── env.js                # Fail-fast env validation (Zod or minimal validator)
│       │   └── constants.js          # Placeholder shared app constants (NODE_ENV values, etc.)
│       ├── middleware/
│       │   └── errorHandler.js       # 404 handler + centralized JSON error response (no stack leaks in prod)
│       └── routes/
│           └── health.routes.js      # GET /api/health
└── ai-service/
    ├── .env.example
    ├── pyproject.toml                # FastAPI, Uvicorn, pydantic-settings, pytest/ruff dev deps
    ├── app/
    │   ├── __init__.py
    │   ├── main.py                   # FastAPI app factory, lifespan, global exception handler
    │   ├── core/
    │   │   ├── __init__.py
    │   │   └── config.py             # Pydantic BaseSettings fail-fast validation
    │   └── api/
    │       ├── __init__.py
    │       └── routes/
    │           ├── __init__.py
    │           └── health.py         # GET /health
    └── tests/
        └── test_health.py            # Smoke test + config validation tests
```

---

## 3. Environment Variable Boundaries (Names & Rules Only)

### `client/.env.example` (PUBLIC — bundled into browser JS!)
| Variable | Purpose | Validation Rule |
| :--- | :--- | :--- |
| `VITE_API_BASE_URL` | Base URL for `server/` REST API | Required, valid `http://` or `https://` URL, no trailing slash |
| `VITE_APP_NAME` | Display name | Optional string, defaults to `NEXORA` |

> **Security invariant:** Never place JWT secrets, MongoDB URIs, Groq API keys, or internal service tokens in `client/.env*`. Anything prefixed with `VITE_` is shipped publicly to every browser.

### `server/.env.example` (PRIVATE — server runtime only)
| Variable | Purpose | Validation Rule |
| :--- | :--- | :--- |
| `NODE_ENV` | Runtime mode | Enum: `development` \| `test` \| `production` |
| `PORT` | HTTP port for Express | Integer `1..65535`, default `5000` |
| `CLIENT_ORIGIN` | Explicit CORS allowlist origin(s) | Required valid URL(s) (never `*` with credentials) |
| `MONGODB_URI` | MongoDB connection string | Valid `mongodb://` or `mongodb+srv://` URI (required in Module 2+; validate format if provided in Module 1) |
| `AI_SERVICE_BASE_URL` | Internal FastAPI base URL | Valid `http://` or `https://` URL, default `http://127.0.0.1:8000` |
| `INTERNAL_SERVICE_SECRET` | Shared secret for `server/` → `ai-service/` | Placeholder in `.env.example`; required non-empty min-length in Module 6+ (or validated from Module 1 as a secret boundary) |
| `LOG_LEVEL` | Logging verbosity | Enum: `debug` \| `info` \| `warn` \| `error` |

> Note: JWT secrets, cookie flags, and upload limits will be added cleanly in Modules 2 and 5 rather than polluting Module 1 with unused variables.

### `ai-service/.env.example` (PRIVATE — internal Python service only)
| Variable | Purpose | Validation Rule |
| :--- | :--- | :--- |
| `APP_ENV` | Runtime mode | Enum: `development` \| `test` \| `production` |
| `HOST` | Bind interface | Default `127.0.0.1` (loopback-only in local dev) |
| `PORT` | Uvicorn port | Integer `1..65535`, default `8000` |
| `LOG_LEVEL` | Logging verbosity | Enum: `DEBUG` \| `INFO` \| `WARNING` \| `ERROR` |
| `INTERNAL_SERVICE_SECRET` | Verifies calls come from `server/` | Required in Module 6+; kept out of `/health` responses |
| `GROQ_API_KEY` | Groq API credential | Optional placeholder in Module 1; required when AI providers activate in Module 6/7 |

---

## 4. Key Design Choices & Trade-Offs

1. **Fail-fast config validation at startup**
   - *Why:* Catching a missing or malformed variable immediately at boot beats mysterious `undefined` crashes halfway through a live interview.
   - *Server choice:* `zod` (tiny, readable, reusable later for REST request validation in Modules 2–10) vs. hand-rolled checks. Recommended: `zod` to avoid reinventing schema validation.
   - *AI choice:* `pydantic-settings` (`BaseSettings`), idiomatic in FastAPI and naturally builds Pydantic skills used across all AI modules.
   - *Client choice:* Lightweight validator module in `src/config/env.js` (no heavy validation bundle needed in the browser for 2 env vars).

2. **App Factory Pattern (`app.js` / `create_app()`)**
   - *Why:* Separating app construction from `listen()` lets automated tests import Express/FastAPI apps cleanly without binding ports or leaking open handles.

3. **Keep `ai-service` bound to `127.0.0.1` by default**
   - *Why:* Reinforces the gateway invariant locally — browsers talk to `server/`, not `ai-service/`.

4. **Strict `.gitignore` before any `.env` exists**
   - *Why:* Ensures local secrets, `node_modules`, `.venv`, and future `uploads/` are never committed by accident.

5. **Minimal Tailwind CSS setup**
   - *Why:* Use current Tailwind Vite setup (`@tailwindcss/vite` or standard PostCSS — we will confirm the exact installed version at implementation time so configuration matches without stale tutorials).

---

## 5. Step-by-Step Implementation Order (Once Approved)

1. Verify root `.gitignore` and create per-service `.env.example` files aligned with the root `.env.example` reference.
2. Scaffold `server/` (`package.json`, `.env.example`, `src/config/env.js`, `src/middleware/errorHandler.js`, `src/routes/health.routes.js`, `src/app.js`, `src/index.js`), install minimal deps, verify boot & fail-fast tests.
3. Scaffold `ai-service/` (`pyproject.toml`, `.env.example`, `app/core/config.py`, `app/api/routes/health.py`, `app/main.py`, `tests/test_health.py`), set up virtualenv, verify boot & pytest.
4. Scaffold `client/` (`package.json`, `.env.example`, `vite.config.js`, `index.html`, `src/config/env.js`, `src/index.css`, `src/App.jsx`, `src/main.jsx`), verify dev server & build.
5. Verify cross-service boundary: `client/` calls `server/` `GET /api/health` cleanly with configured CORS; `ai-service/` responds independently on `GET /health`.
6. Update `docs/ROADMAP.md` and `docs/DEVELOPMENT_LOG.md` to mark Module 1 complete and document files/functions/edge cases.

---

## 6. Acceptance Criteria

- [ ] Running `git status` after creating local `.env` files confirms `.env`, `node_modules/`, `.venv/`, and build outputs are ignored.
- [ ] Starting `server/` with valid env returns `200 OK` from `GET /api/health` with `{ status: "ok", service: "nexora-server", env, timestamp }` (no secrets or internal URIs leaked).
- [ ] Starting `server/` with an invalid `PORT`, invalid `CLIENT_ORIGIN`, or invalid `NODE_ENV` fails immediately on startup with a clear error message listing the bad field(s).
- [ ] Starting `server/` with an unknown route returns a consistent `404` JSON payload; simulated errors hide stack traces when `NODE_ENV=production`.
- [ ] Starting `ai-service/` with valid env returns `200 OK` from `GET /health` with `{ status: "ok", service: "nexora-ai-service", env }`.
- [ ] Starting `ai-service/` with invalid `PORT` or `APP_ENV` fails fast with a clear Pydantic validation error.
- [ ] `pytest` passes in `ai-service/` covering `/health` and invalid config failure cases.
- [ ] `client/` builds cleanly (`npm run build`), validates `VITE_API_BASE_URL` at startup, displays a readable configuration error screen (not a blank crash) if missing/invalid, and fetches `server/` `/api/health` without CORS errors.
- [ ] No secrets appear anywhere in source files, `.env.example`, or client bundles.
- [ ] No future-module code (auth, Mongo models, Socket.io, WebRTC, Groq calls) is included.

---

## 7. Remaining Architectural Risks & Unresolved Decisions

Please clarify these before we begin implementing Module 1:

1. **Frontend language mismatch (Important):** Your initial prompt listed **TypeScript** for `client/`, while the architectural decisions specified **JavaScript** (`client/ — React, javascript and Tailwind CSS`). Docs currently follow **JavaScript**. Confirm that JavaScript is intentional (and note whether `server/` should also be JavaScript).
2. **Node.js module system for `server/`:** Prefer **ESM (`"type": "module"`)** (recommended — matches modern Vite/React JS syntax and cleaner imports) or **CommonJS (`require`)**?
3. **Python environment tooling for `ai-service/`:** Prefer standard `python -m venv` + `pyproject.toml` (pip), or `uv` / `poetry`? (Also share which Python version you have installed if known.)
4. **MongoDB connection timing:** Keep `MONGODB_URI` optional/placeholder in Module 1 and connect Mongoose in Module 2 (keeps Module 1 testable with zero external services), OR install & verify MongoDB connection right in Module 1?
5. **Internal service auth mechanism (affects Module 6, good to note early):** Start with a constant-time-compared shared secret header (`X-Internal-Service-Token`) over localhost/private network, or short-lived service-signed JWTs?
6. **Consent revocation retention detail (affects Module 8):** When a participant revokes consent mid-interview, should already-captured transcript segments be **retained read-only (frozen)** until manual deletion, or should the revoking participant immediately choose between **freeze vs. delete now**?
7. **Audio chunk format & privacy trade-off (affects Module 8):** Note that Groq Whisper chunked transcription can split words across chunk boundaries and add a few seconds of latency; Module 8 will need overlap/dedupe strategy or VAD (voice activity detection) boundaries.
8. **STUN/TURN hosting (affects Module 4):** Self-hosted `coturn` (via Docker) vs. managed TURN provider (e.g., Metered/Twilio) for testing symmetric NATs.
