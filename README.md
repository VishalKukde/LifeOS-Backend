# LifeOS Backend

Express + TypeScript + MongoDB modular monolith.

1. `cp .env.example .env` and set `MONGODB_URI` (and optionally `REDIS_URL`).
2. `npm run dev` -> http://localhost:5000/api/v1/health and `/ready`.
3. Checks: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`.

