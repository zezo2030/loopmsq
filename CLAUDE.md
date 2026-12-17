# loopmsq

Monorepo for Kantic: `apps/api` (NestJS + TypeORM, PostgreSQL, Redis),
`apps/admin` (admin dashboard, React + Vite + antd) and `apps/branch`
(branch-manager dashboard, React + Vite + antd). Each app has its own
`package.json` and `node_modules`; run commands inside the app folder.

## Fresh checkout

```text
cd apps/api && npm ci
cd apps/admin && npm ci
cd apps/branch && npm ci
```

## Commands

| App | Dev server | Checks |
| --- | --- | --- |
| api | `npm run start:dev` (port from `PORT`, default 3000) | `npm run build`, `npm test` (jest unit `*.spec.ts`), `npm run test:e2e`, `npm run lint` |
| admin | `npx vite --port <port>` | `npm run build` (runs `tsc -b`), `npm run lint`, `npm run i18n:check` |
| branch | `npx vite --port <port>` | `npm run typecheck`, `npm run build`, `npm run lint` |

The API needs a running PostgreSQL and Redis. Environment variables (names only,
see `apps/api/.env.example`): `DATABASE_HOST`, `DATABASE_PORT`,
`DATABASE_USERNAME`, `DATABASE_PASSWORD`, `DATABASE_NAME`, `REDIS_HOST`,
`REDIS_PORT`, `REDIS_PASSWORD`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `PORT`,
`API_PREFIX`, `ENCRYPTION_KEY`, `UPLOAD_DEST`, `MOYASAR_SECRET_KEY`,
`MOYASAR_PUBLIC_KEY`, `PAYMENT_WEBHOOK_SECRET`. The dashboards read
`VITE_API_BASE`. Never commit `.env` files.

UI text is Arabic-first: add new strings to both `locales/ar/common.json` and
`locales/en/common.json` of the app you change.

## Agent skills

- Issue tracker: [docs/agents/issue-tracker.md](docs/agents/issue-tracker.md) (GitHub Issues, `zezo2030/loopmsq`)
- Triage labels: [docs/agents/triage-labels.md](docs/agents/triage-labels.md)
- Domain docs: [docs/agents/domain.md](docs/agents/domain.md)
- Factory engineering policy: [factory/skill-policy.md](factory/skill-policy.md)

Merge policy: Publish the PR and wait. Merge only after this user approves the
specific PR at the reviewed head and base commits. Agent APPROVE is readiness only.
