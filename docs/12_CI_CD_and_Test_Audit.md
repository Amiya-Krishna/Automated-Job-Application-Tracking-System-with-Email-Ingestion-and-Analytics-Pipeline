# CI/CD and Test Audit

## Scope

This audit is based on the repository's package manifests, CI workflow, mobile role-sync integration test, server Chromium discovery E2E test, deployment topology, and QA report. It is a source-level audit; the branch workflow must run before any new test totals or pass claims are made.

## Current automated test inventory (documented baseline)

| Component | Documented tests | Runner |
|---|---:|---|
| Server | 381 | Node.js `node:test` |
| Web | 84 | Vitest + React Testing Library |
| Mobile | 84 | Node.js `node:test` |
| Browser extension | 99 | Node.js `node:test` |
| **Total** | **648** | |

The QA report documents 353 server tests passing in an offline environment and 28 environment-gated tests (8 PostgreSQL and 20 Chromium). The CI workflow now explicitly provisions PostgreSQL and Playwright Chromium before running the server suite. The authoritative pass/skip totals are the GitHub Actions run summary, not this inventory.

## High-value coverage to retain

- Authentication, access/refresh token rotation, revocation and account lifecycle.
- User/admin authorization and deep-link/capability boundaries.
- Global/private job visibility and multi-user data isolation.
- PostgreSQL migration chain, ownership constraints, cascades and scoped uniqueness.
- Gmail ingestion and resume-tailoring evidence constraints.
- Mobile role/capability synchronization and backend integration.
- Browser extension extraction and parity with the server's shared extractor.
- Discovery adapter behavior under bot walls, DOM changes and detail-page failures.

## Source-level findings

1. Mobile `test` and `test:integration` both target `tests/**/*.test.cjs`; they are aliases for the same suite.
2. Mobile `test:critical` previously ran the same complete suite. It now targets `tests/role-sync.integration.test.cjs`, a focused high-value role/capability contract test.
3. CI must continue to run `npm test` so the focused command does not replace full coverage.
4. The server discovery E2E suite skips when Chromium is not available. CI now installs Chromium explicitly and sets `PLAYWRIGHT_BROWSERS_PATH`.
5. The browser extension and mobile integration suites import shared server modules; CI installs server dependencies before running those suites.
6. Cross-client compatibility is currently verified through source-level and integration assertions, including mobile role/capability checks and server/extension extractor parity. This is not a formal OpenAPI contract or full live-device E2E test.

## Deletion policy

Do not remove the test directory or tests based only on file count. Remove a test only after confirming that its behavior is obsolete, duplicated without additional assertions, or covered by a stronger test. Keep regression tests for previously fixed bugs. Any deletion should include a reason and replacement coverage.

## Recommended next test investments

- Add a generated API schema or versioned contract for backend routes consumed by web/mobile/extension.
- Add contract tests for representative auth, jobs, resumes, notifications and admin endpoints against all client API wrappers.
- Keep live external-provider checks fixture-based in CI; do not make CI depend on job-board availability.
- Add worker/Redis integration coverage with ephemeral services if queue behavior changes.
- Add browser-extension packaging/manifest validation and artifact upload.
- Add coverage reporting only after agreeing on meaningful per-module thresholds; avoid a misleading repository-wide percentage.

## Release safety

- CI is a required precondition for deployment.
- Production deployment must be protected by GitHub Environment reviewers.
- Migrations run as a pre-deploy/release command using `prisma migrate deploy`.
- API health is checked after deployment. Worker/queue health requires a separate operational check.
- Deployment secrets belong in GitHub Environments, never in the repository.
