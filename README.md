# NEXORA 2.0

AI-powered 1:1 human-to-human interview and collaboration platform with consent-gated, real-time AI assistance.

> **Current Status:** **Module 2 (Authentication & Authorization)** implemented — awaiting review/approval before starting Module 3 (Private Interview Rooms, Per-Room Roles, Socket.io Signaling & Chat).

## Repository Structure

```text
NEXORA/
├── client/                  # React + Vite + JavaScript + Tailwind CSS + React Router + Axios
├── server/                  # Node.js + Express (ESM) + Mongoose + Zod
├── ai-service/              # Python + FastAPI + Pydantic Settings
│
├── docs/
│   ├── PROJECT_OVERVIEW.md  # Vision, roles, and end-to-end lifecycle
│   ├── REQUIREMENTS.md      # Confirmed vs. deferred functional & security requirements
│   ├── ARCHITECTURE.md      # Topology, data flows, trust boundaries, consent lifecycle
│   ├── TECH_STACK.md        # Stack rationale, model routing, deferred infrastructure
│   ├── DATABASE_DESIGN.md   # Target MongoDB/Mongoose collection blueprint
│   ├── API_DESIGN.md        # REST, Socket.io, and internal FastAPI contracts
│   ├── AI_WORKFLOWS.md      # STT pipeline, question gen, LangGraph eval, reports
│   ├── ROADMAP.md           # 11-module incremental plan and status tracker
│   ├── DEVELOPMENT_LOG.md   # Decisions, milestones, and progress log
│   ├── decisions/
│   │   └── ADR-001-initial-architecture.md
│   └── modules/
│       └── module-01-plan.md
│
├── AGENTS.md                # Development contract and rules
├── README.md                # Project entry point (this file)
├── .gitignore               # Secret, build, and artifact exclusions
└── .env.example             # Root placeholder environment reference
```

---

## Quick Start (Module 1)

### Prerequisites
- **Node.js** `>= 20.x` and **npm**
- **Python** `>= 3.9` (for `ai-service/`)
- **MongoDB** running locally (`mongodb://127.0.0.1:27017/nexora`) or a MongoDB Atlas URI

### 1. Environment Setup
Copy each service's `.env.example` to `.env` (never commit `.env` files):

```powershell
Copy-Item server\.env.example server\.env
Copy-Item client\.env.example client\.env
Copy-Item ai-service\.env.example ai-service\.env
```

> **Security reminder:** Variables prefixed with `VITE_` in `client/.env` are bundled publicly into the browser. Never place secrets, database URIs, or API keys in `client/.env`.

### 2. Install & Run `server/` (Express + Mongoose)
```powershell
cd server
npm install
npm run dev        # starts http://localhost:5000 (uses Node --watch)
```
Health check: `GET http://localhost:5000/api/health` (returns `200 ok` when MongoDB is connected, `503 degraded` if disconnected).

Run server unit tests:
```powershell
npm test
```

### 3. Install & Run `ai-service/` (FastAPI)
```powershell
cd ai-service
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```
Health check: `GET http://127.0.0.1:8000/health`

Run AI service smoke tests:
```powershell
pytest
```

### 4. Install & Run `client/` (React + Vite + Tailwind)
```powershell
cd client
npm install
npm run dev        # starts http://localhost:5173
```
Production build check:
```powershell
npm run build
```

---

## Documentation Index

- [AGENTS.md](AGENTS.md) — Development rules, invariants, and learning workflow
- [Project Overview](docs/PROJECT_OVERVIEW.md) — Vision, dual engineering/learning goals, lifecycle
- [Requirements](docs/REQUIREMENTS.md) — Confirmed requirements vs. deferred proposals
- [Architecture](docs/ARCHITECTURE.md) — Service topology, trust boundaries, consent state machine
- [Tech Stack](docs/TECH_STACK.md) — Core stack, centralized model routing, deferred infra
- [Database Design](docs/DATABASE_DESIGN.md) — Planned MongoDB collections, indexes, and retention
- [API Design](docs/API_DESIGN.md) — Public REST, Socket.io scopes, internal FastAPI contracts
- [AI Workflows](docs/AI_WORKFLOWS.md) — STT, question generation, LangGraph evaluation, reports
- [Roadmap](docs/ROADMAP.md) — 11-module incremental build order
- [Development Log](docs/DEVELOPMENT_LOG.md) — Chronological record of decisions and progress
- [ADR-001: Initial Architecture](docs/decisions/ADR-001-initial-architecture.md) — Key decisions and alternatives
- [Module 1 Plan](docs/modules/module-01-plan.md) — Detailed plan and acceptance criteria for Module 1
