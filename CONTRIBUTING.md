# Contributing to Coherence

Thank you for your interest in Coherence. All external contributions require explicit review and approval from the repository owner prior to merge.

> **Copyright & Licensing Notice**: Copyright ownership and rights are stated in [LICENSE](LICENSE). All rights reserved. Coherence is a college minor project; see [LICENSE](LICENSE). No general permission is granted to copy, modify, redistribute, or commercially use original Coherence code without prior written authorization from the copyright holders, subject to applicable law and GitHub's terms. External contributions require explicit owner approval before merge.

---

## Local Development Setup

1. Review the [README](README.md) for prerequisites (`Bun 1.4.4+`, `Node.js 20+`, and optional `PostgreSQL`).
2. Start the backend (`http://localhost:4000`):
   ```bash
   cd server
   cp .env.example .env
   bun install
   bun run dev
   ```
3. Start the frontend (`http://localhost:3000`):
   ```bash
   cd client
   cp .env.example .env.local
   bun install
   bun run dev
   ```
4. Leave `DATABASE_URL` empty in `server/.env` to use embedded PGlite (`server/data/pglite`), or point it to a disposable local PostgreSQL database.

---

## Coding and Architecture Conventions

- **TypeScript & Strictness**: Keep `client` and `server` TypeScript checks (`tsc --noEmit`) and `client` ESLint (`npm run lint`) clean.
- **CRDT & Editor Sync**: Document edits use Yjs CRDTs (`client/src/lib/sync/SyncProvider.ts`, `textFields.ts`, `server/src/sync.ts`). Preserve character-level concurrent editing semantics and revision-specific durable save acknowledgements (`SerialSaver`).
- **Single-Instance Backend Model**: The backend maintains live Yjs rooms, rate limits, OAuth state, and WebSocket tickets in memory and enforces single-instance database ownership via `server/src/instanceLock.ts`. Do not introduce multi-instance shared state assumptions without a full architecture review.
- **CSP & Security Boundaries**: Production builds use a two-pass hash-pinned Content Security Policy (`scripts/build-csp.mjs`, `client/security/csp.ts`, `client/security/build-policy.ts`). Never add `unsafe-eval`, `unsafe-inline` script fallbacks, or disable startup verification guards.
- **Local Fonts**: Preserve committed `Inter` and `Sora` WOFF2 assets and `client/public/font-licenses/` notices ([Font Provenance](docs/fonts.md)).

---

## Branch and Pull Request Guidelines

1. Create a focused feature or fix branch from `main` (do not commit directly to `main`).
2. Keep changes scoped to the task; avoid unrelated formatting churn or generated build artifacts.
3. Write clear, descriptive commit messages.
4. Do not force-push shared branches or modify release tags.
5. External pull requests require explicit repository owner review and approval before merging.

---

## Testing Requirements

Run checks proportionate to the area you changed before opening a pull request:

- **Backend changes (`server/`)**:
  ```bash
  cd server
  bun x tsc --noEmit
  bun test
  ```
  If modifying PostgreSQL locking, migrations, or quota logic, also run `PG_TEST_URL=... bun test test/postgres.test.ts`.
- **Frontend changes (`client/`)**:
  ```bash
  cd client
  node ./node_modules/typescript/bin/tsc --noEmit
  npm run lint
  ```
  Plus the relevant targeted suites: `npm run test:csp`, `npm run test:collab`, `npm run test:sync`, `npm run test:dom`, `npm run test:logic`, `npm run test:history`, `npm run test:mentions`, `npm run test:timeline`, or `npm run test:browser`.

---

## Security and Credential Handling

- Never commit `.env`, `.env.local`, `JWT_SECRET`, database connection strings, OAuth client secrets, session cookies, or provider tokens.
- Use synthetic accounts and disposable test databases for verification.
- Report security issues privately through [SECURITY.md](SECURITY.md), never in public issues or PRs.

---

## AI-Assisted Contributions

AI coding agents and AI-assisted contributors must:

- Read and follow [client/AGENTS.md](client/AGENTS.md) before modifying Next.js 16 code (API and App Router conventions differ from older Next.js versions).
- Inspect the relevant architecture and security contracts in `docs/` (such as [Collaboration](docs/collaboration.md), [CSP Deployment](docs/csp-deployment.md), [Authentication](docs/authentication.md), and [Security](docs/security.md)) before proposing changes.
- Verify all claims, paths, and test results directly against command output, and clearly disclose AI assistance in pull request descriptions.
