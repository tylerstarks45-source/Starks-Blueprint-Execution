# Phase 25A Source Reconciliation Decisions

This document records the isolated dry-run disposition for the certified ASCENSION source tree. It is preparation evidence only; it does not perform or authorize active Replit synchronization.

## Verified identities

- Authoritative GitHub main: `a85997c45adac7fe4ebe3c8ed2d559db00d2beaa`
- Authoritative tree: `72c4536227f352a63a1c6dc86fc42f909aa18e64`
- Replit task-worktree HEAD: `9fbbde2914cfcba4bb723d2bb3a284a075b877e8`
- Replit task-worktree tree: `969d07f10aeaf197a8cc49ffe21fcea636caf8fc`
- Recovery checkpoint branch in Replit: `backup/phase25a-pre-sync-20260102T0755Z` at `9fbbde2914cfcba4bb723d2bb3a284a075b877e8`

## Reconciliation policy applied

1. Adopt certified authoritative GitHub content for missing and semantically superseded product/runtime/test files.
2. Preserve the five existing Replit backup artifacts outside the source overlay; they are never copied into ordinary GitHub history or overwritten.
3. Preserve the 31 Replit-only evidence documents as external evidence inventory, not product source. Their functional content was already represented by the authoritative implementation.
4. Quarantine the two `.tmp-create-e2e-user.mts` utilities for owner review; they are not promoted or executed.
5. Preserve `.agents` memory/metadata as environment continuity evidence outside product runtime. The authoritative tree remains the product source of truth.
6. Retain the authoritative OpenRouter-only dependency posture. The stale direct OpenAI linkage present in the Replit lockfile is not reintroduced.
7. Retain authoritative hardened worker/test/audit scripts; the Replit versions had no proven unique product feature to preserve.

## Runtime and port reconciliation

The authoritative `.replit` production posture is retained: VM deployment target, repository build command, and `scripts/replit-production-start.sh` launching the API and persistent worker together. The public development routing remains web port `22333` on external port `80`; mobile port `18115` is not mapped to the root domain.

Replit-specific development values preserved in `.replit`:

- `APP_URL` for the authenticated workspace-preview host.
- `RUNTIME_EMBEDDED_WORKERS=false` so development matches the separate persistent-worker posture.
- `PUBLIC_ROLLOUT_OPEN=false` as an explicit rollout safety gate.
- `STARKS_RELEASE_SHA` updated to the certified authoritative commit instead of the stale Replit value.

## Result

The candidate is the certified authoritative product tree plus this reconciliation record, the environment-safe `.replit` values above, and the regenerated machine-readable certification artifact whose `.replit` runtime-file hash matches this candidate. It intentionally contains no plaintext database backup, credential, private customer record, Replit evidence archive, or temporary user-creation utility.

## Phase 25B target refinement

The running SGG application was conclusively resolved to the Replit Main workspace, not the earlier task worktree. The Main running API and frontend process working directories are `/home/runner/workspace`; Main HEAD is `af09c66fae860884dfe1f44a7a1710bf50b73202` with tree `7ccb9feb92a62bc6423e259199f486c86c5f9221`, and the task-worktree recovery artifacts are not present in that running Main workspace.

The Main-only orbital-room source was compared against the certified implementation. The orbital-room runtime, assets, skills, and documentation are already represented in the authoritative tree; the differing Main copies of `OrbitalScene.jsx`, `OrbitalRoomPreview.jsx`, `artifacts/web/package.json`, `artifacts/web/vite.config.ts`, `pnpm-lock.yaml`, and `scripts/src/db-schema-audit.ts` are older or superseded variants rather than unique unrepresented product features. The candidate therefore retains the authoritative improved versions.

One Main-only `.agents` metadata entry records the pre-convergence database backup as a legitimate recovery artifact. That metadata entry is preserved in this candidate as evidence continuity; no plaintext backup is committed.

`APP_URL` is corrected from the task-workspace preview host to the actual Main workspace development host `https://4ee81d4a-7687-4e53-938a-35ca1024c0e3-00-24e4u9c2ntfw3.riker.replit.dev`.

Active Replit source, database, deployment, credentials, providers, payments, and public launch state remain untouched by this candidate.
