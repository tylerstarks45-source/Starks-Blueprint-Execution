# STARKS GLOBAL GROUP — PROJECT ASCENSION PHASE 15 IMPLEMENTATION REPORT

## 1. Implementation summary

Phase 15 implements APEX autonomous software engineering from controlled application intake through reviewed change evidence. Before this phase, the Software Engineering Brain could execute a caller-supplied controlled change and repair caller-supplied fault content, but it did not autonomously decompose a software objective, generate its own source/test patch, diagnose an existing failure through centralized intelligence, iterate corrective patches, run dedicated typecheck/build verification, or prove a visible feature in a browser preview.

The implementation provides:

- owner-scoped autonomous software task execution through the Software Engineering Brain/APEX boundary;
- controlled intake of an existing application from a credential-free public repository, factory build, or explicit controlled file materialization;
- isolated workspace and branch establishment using the existing software-engineering execution authority;
- architecture inspection, dependency analysis and implementation-planning evidence;
- baseline test execution before feature mutation;
- centralized schema-validated OpenRouter patch planning and debugging through `completeStructured` with the `code_generation` capability and `software_engineering` routing profile;
- bounded workspace-context construction from owner-scoped source files without reading credential-like paths;
- generated-patch validation before mutation, including unsafe-path, sensitive-path, dependency-manifest/lockfile, process/environment-access and dynamic-code rejection;
- bounded inference-guided debugging with a maximum of four centralized patch planning/repair requests per autonomous task;
- dedicated `run_typecheck` and `run_build` engineering operations instead of misusing generic terminal execution;
- controlled loopback preview execution;
- browser-level validation of explicit visible expected text with screenshot/text evidence hashes;
- code, security and performance review artifacts;
- final local Git commit, pull-request evidence package and deployment handoff preparation without external pull-request creation or production deployment;
- durable final autonomous-task artifacts and recovery checkpoint metadata;
- authenticated API contract operations and regenerated Phase 43/OpenAPI frontend-contract mappings;
- truthful APEX metadata describing the autonomous software boundary.

This is controlled autonomous engineering infrastructure. It is not unrestricted shell access, production deployment, external provider repository mutation, dependency procurement, or a guarantee that generated software will be correct in every repository.

## 2. Exact changed source paths

Implementation paths:

- `artifacts/api-server/src/lib/apex/software-engineering-autonomy.ts`
- `artifacts/api-server/src/lib/apex/index.ts`
- `artifacts/api-server/src/lib/cognitive-foundation/engineering-brain-implementations.ts`
- `artifacts/api-server/src/lib/cognitive-foundation/register-engineering-brains.ts`
- `artifacts/api-server/src/lib/software-engineering/index.ts`
- `artifacts/api-server/src/routes/apex.ts`

Validation path:

- `artifacts/api-server/src/__tests__/ascension-phase15-apex-autonomous-software.test.ts`

Frontend/backend contract evidence paths:

- `docs/engineering/titan/phase43-audit.json`
- `docs/engineering/titan/phase43-capability-map.json`
- `docs/engineering/titan/phase43-frontend-contracts.md`
- `lib/api-spec/openapi.yaml`
- `lib/api-client-react/src/generated/api.schemas.ts`
- `lib/api-client-react/src/generated/api.ts`
- `lib/api-zod/src/generated/api.ts`
- `lib/api-zod/src/generated/types/index.ts`
- `lib/api-zod/src/index.ts`
- `lib/api-zod/src/generated/types/postApexSoftwareEngineeringTasksContractBody.ts`

Documentation/ledger paths:

- `docs/engineering/ascension/phase15/ascension-apex-autonomous-software-ledger.json`
- `docs/engineering/ascension/phase15/phase15-implementation-report.md`

No database schema migration was added because the existing engineering workspace, operation, artifact, event and factory-revision tables already provide the required durable execution evidence. No dependency manifest was changed. No frontend runtime source was changed. No Replit workspace file was changed. No existing route was removed.

## 3. Architecture decisions

### 3.1 APEX supplies autonomy; the existing software-engineering system retains execution authority

The new APEX layer performs requirement decomposition, workspace-context selection, centralized patch planning and iterative debugging decisions. It does not implement a second shell, file writer, preview manager, browser runner or Git authority. Every mutation and execution still passes through the existing owner-scoped engineering workspace operations, including filesystem confinement, sensitive-path denial, command allowlisting, scrubbed child environments, network policy metadata, loopback-only browser verification and durable operation artifacts.

### 3.2 Centralized inference plans patches; deterministic systems execute and verify them

Patch generation and failure diagnosis use `completeStructured`, the centralized OpenRouter gateway helper, with strict schema validation. The model is asked for structured file changes only. The platform then validates those changes, applies them through `apply_changes`, runs deterministic typecheck/tests/build/preview/browser verification, and records artifacts. Model output is therefore untrusted input to the governed execution system, not direct authority.

### 3.3 Generated patches are safety-filtered before application

Inference-generated patches may not mutate dependency manifests or lockfiles in this phase, target sensitive/credential-like paths, traverse the workspace, mutate internal `.sgg-engineering` runtime files, or introduce obvious child-process, environment-variable, `eval`, or dynamic `Function` access. This is a heuristic safety boundary layered over the existing workspace sandbox, not a proof that all generated code is safe.

### 3.4 Existing application state is baselined before feature mutation

Controlled file intake is committed as an existing-application baseline before autonomous work. Factory/repository intake already has repository or materialized baseline state. The orchestrator runs baseline tests first. If they fail, it records debug evidence and uses bounded centralized inference to repair the existing defect before feature implementation. This directly satisfies the injected-bug acceptance scenario without conflating baseline repair and feature generation.

### 3.5 Build and typecheck evidence are explicit operations

`run_typecheck` and `run_build` are dedicated engineering operations. They execute configured package scripts through the controlled package-script path and record durable artifacts. The orchestrator never claims typecheck/build success when the corresponding script is absent; the output separately exposes applicability and pass state.

### 3.6 Browser verification requires explicit visible evidence

APEX autonomous tasks require at least one `browserExpectText` value. The loopback preview is considered feature-verified only when the browser body contains the expected visible text. Text and screenshot digests are recorded; raw screenshot bytes are not exposed through the autonomous output.

### 3.7 No external pull request or production deployment is created

The final step prepares a local reviewed-change package and deployment handoff evidence. Provider-authenticated pull-request creation, merge, deployment and production activation remain outside the authorized boundary.

## 4. Existing functionality preserved

The initialized cognitive inventory remains:

- **25 brains**;
- **139 cognitive capabilities** after the Software Engineering Brain gained three explicit autonomous-engineering capabilities;
- **430 extension points**.

Existing functionality preserved:

- the existing controlled software-change brain operation and its caller-supplied repair workflow;
- software-factory workspace materialization and revision synchronization;
- engineering workspace ownership, filesystem, sensitive-path, command, network-policy, preview, browser, Git and artifact controls;
- the APEX unfamiliar-business lifecycle and authorization boundary;
- OpenRouter as the exclusive inference gateway;
- ASH Control authorization for the interactive/mutating API endpoint;
- all 68 existing unified ASH tool contracts; no new ASH tool was added;
- all lower ASCENSION phases, including governed MCP and computer/browser operation.

## 5. Actual execution evidence

The controlled acceptance fixture proves the following actual operations:

1. materializes an existing controlled Node/browser application with source, test, build and typecheck scripts;
2. commits that materialization as the existing-application baseline;
3. runs baseline tests and observes the injected status defect as a real failing test;
4. creates deterministic failure-debug evidence;
5. sends bounded workspace source context and failure output to the centralized structured-inference boundary;
6. receives a schema-shaped corrective patch and applies it to the actual workspace file;
7. reruns the real test harness and verifies the injected defect is repaired;
8. sends the feature objective and workspace context to centralized structured inference;
9. receives and applies an inference-generated multi-file feature patch touching actual source, HTML and regression-test files;
10. verifies the modified workspace file contains both the repaired status behavior and the requested launch-readiness feature;
11. runs post-feature unit/regression tests successfully;
12. runs the configured typecheck script successfully;
13. runs the configured application build script successfully and produces build output inside the controlled workspace;
14. starts a loopback-only application preview;
15. loads the running preview in controlled Chromium;
16. verifies the visible browser text `Autonomous revenue operations ready`;
17. records browser text and screenshot evidence hashes;
18. stops the preview after verification;
19. records code-review, security-scan and performance-review artifacts;
20. creates a local Git commit and pull-request evidence package;
21. prepares deployment handoff evidence while explicitly not deploying;
22. writes a durable autonomous-task artifact and recovery checkpoint;
23. archives the workspace cleanly;
24. rejects an inference-generated dependency-manifest mutation before it is applied.

No live provider inference, external repository mutation, external pull request, production deployment, financial transaction or real commercial service was used. The controlled test mocks `completeStructured` so the execution pathway can be verified deterministically without using an unauthorized live credential; production inference still must pass through the real centralized OpenRouter gateway.

## 6. Tests executed

Validation executed locally on the Phase 15 implementation source:

1. Focused controlled acceptance harness using `artifacts/api-server/src/__tests__/ascension-phase15-apex-autonomous-software.test.ts` against disposable SCRAM-authenticated PostgreSQL databases.
2. Full isolated backend convergence harness: `sh scripts/test-convergence-backend-isolated.sh`.
3. API TypeScript typecheck: `cd artifacts/api-server && node ../../node_modules/typescript/bin/tsc -p tsconfig.json --noEmit`.
4. Workspace/library TypeScript typecheck after generated clients: `node scripts/pnpm-shim.cjs run typecheck:libs`.
5. Web production build: `node scripts/pnpm-shim.cjs --filter @workspace/web run build`.
6. Phase 43 contract regeneration and structural verification, including OpenAPI/React/Zod generated-client regeneration.
7. Machine-readable ledger JSON validation.
8. Sanitized secret scan and whitespace diff validation before commit.

## 7. Tests passed, failed and skipped

Final controlled validation results:

- Focused Phase 15 acceptance suite: **2 passed / 0 failed / 0 skipped** across 1 passed file.
- Migration validation in the focused harness: **67/67 migration records verified in both disposable databases** before test execution.
- Full isolated ordinary regression: **1,028 passed / 2 intentionally skipped / 0 failed across 151 passed files and one skipped file**.
- Worker/TEI convergence regression: **3 passed / 0 failed / 0 skipped across 2 passed files**.
- Migration validation in the full harness: **67/67 migration records verified in both disposable ordinary and worker/TEI databases** before regression execution.
- API TypeScript typecheck: passed.
- Workspace/library TypeScript typecheck: passed.
- Web production build: passed.
- Phase 43 structural verification: passed with **1,692 operations**, 1,521 path entries and zero missing scanned operations.
- Generated React/Zod client regeneration: passed.
- Machine-readable ledger JSON validation: passed.
- Sanitized staged secret scan: passed with zero unique findings.
- `git diff --cached --check`: passed.

No Phase 15 acceptance test was skipped in the final focused run. The two ordinary-suite skips are pre-existing intentional external-provider skips unrelated to Phase 15.

## 8. Security verification

Security controls implemented or preserved:

- authenticated owner-scoped API execution;
- business/project ownership verification through the existing workspace creation path;
- ASH Control `build` authorization for the interactive/mutating autonomous-task route;
- centralized OpenRouter inference only; no alternative provider or direct model SDK pathway was added;
- inference cost/request bounds: cumulative run-level enforcement of at most four patch planning/debugging requests per task and a conservative 2,000,000-micro authority ceiling in brain/API use;
- bounded workspace context: at most 12 source files and 120,000 prompt characters per inference request;
- credential-like files are excluded from workspace file inventory/read operations;
- generated patches reject unsafe paths, sensitive paths, internal runtime paths, dependency manifests/lockfiles, process/environment access and dynamic-code primitives before application;
- existing workspace path traversal, symlink, file-size and file-count controls remain active;
- existing terminal command allowlisting and scrubbed child environments remain active;
- browser validation is restricted to loopback preview targets;
- no host credentials are intentionally exposed to generated code;
- no unrestricted production shell access is added;
- no external pull request, merge, deployment or production mutation is performed;
- repository cloning remains limited to credential-free public HTTPS URLs and the `public-git` workspace network policy;
- sanitized staged secret scan and diff whitespace validation are part of the final checkpoint evidence.

## 9. Cost and performance evaluation

- Autonomous planning/debugging introduces real inference cost only when the centralized gateway is live; the controlled acceptance path used a deterministic gateway mock and zero provider cost.
- Each task is capped at four inference patch planning/debugging requests.
- Workspace context is bounded to 12 files/120,000 characters per inference request.
- The API endpoint is synchronous and intentionally conservative; long-running asynchronous orchestration remains a later persistent-execution concern.
- The orchestrator reuses the existing workspace operation/artifact path rather than duplicating databases or control planes.
- Static previews are loopback-only and stopped after browser validation in the acceptance flow.
- Typecheck/build performance depends on the target project scripts; no package installation or new dependency procurement was added.

## 10. Frontend contract updates

The authenticated backend contract surface is:

- `GET /api/apex/software-engineering/metadata`
- `POST /api/apex/software-engineering/tasks`

Phase 43 regeneration now reports **1,692 operations** and **1,521 path entries** with zero missing scanned operations. Generated React Query and Zod clients were regenerated. `POST /apex/software-engineering/tasks` has a generated request-body type; server-side zod validation remains authoritative because static OpenAPI generation cannot fully represent the imported discriminated/refined schema.

No frontend runtime page was changed in Phase 15. The contract is ready for Replit/frontend integration without inventing missing backend behavior.

## 11. Remaining limitations

- Controlled validation mocks `completeStructured`; it proves the execution pathway and centralized-gateway contract without spending or requiring live provider inference. Real-world patch quality depends on the authorized live model.
- Dependency analysis is evidence-only in this phase. Autonomous dependency-manifest/lockfile mutation is intentionally blocked pending a separate owner-approved dependency workflow.
- Repository intake supports credential-free public HTTPS repositories through `public-git`, factory builds, or controlled initial file materialization. Private repository credential handling is not implemented here.
- The autonomous API endpoint executes synchronously. It does not yet provide distributed background continuation or multi-process recovery.
- Successful tasks preserve workspace/Git/artifact recovery evidence, but failed tasks archive the workspace and do not automatically resume from the same idempotency key.
- Typecheck/build are executed when package scripts exist. The system does not invent a universal build for every possible repository shape.
- Typecheck/build package scripts must resolve to one existing allowlisted bounded command; shell composition and package-script indirection are intentionally not executed as trusted host commands.
- Browser verification currently proves explicit visible text and captures evidence hashes; it is not yet a generalized multi-step browser-test planner.
- Generated-patch static safety checks are heuristic and layered over the workspace sandbox; they are not a complete proof of generated-code safety.
- Package scripts that use parent-traversing filesystem APIs can expose platform-specific Node-permission sandbox friction; the controlled acceptance build uses direct bounded file IO and passed.
- No external pull request, merge, production deployment, public activation, financial transaction or live provider inference was performed.

## 12. Reviewed source checkpoint

Implementation checkpoint:

- commit: `63b26ed9d01f7d46d488825a2e3d11ee0da36e96`
- tree: `b5e020004d8d4c645bf787911b0b1651e1f10413`

The final controlled PR head may include a subsequent documentation-only checkpoint-recording commit; the implementation and validation evidence above applies to the implementation tree recorded here.

## 13. Recovery instructions

1. Do not delete the engineering workspace, operation, artifact or event rows for a completed autonomous task.
2. Recover the final evidence by loading the `autonomous_software_task` artifact for the workspace id.
3. Inspect the workspace root recorded in the engineering workspace row and the branch named in the recovery checkpoint.
4. Use the final commit SHA in the recovery checkpoint to inspect the exact reviewed local change.
5. Re-run verification inside the scoped workspace only through engineering operations; do not copy host credentials into the workspace or execute generated code with unrestricted host shell privileges.
6. If the workspace files were removed, use the durable operation/artifact rows to determine the objective, inference receipts, changed-file hashes, test/build/browser evidence and failure point; recreate a fresh controlled intake rather than fabricating missing evidence.
7. If a factory build was attached, inspect the factory revision synchronization artifact before creating another revision.
8. External pull-request creation, merge or deployment requires separate owner authorization.

## 14. Exit-gate determination

The Phase 15 exit gate is satisfied for the controlled acceptance scope: an existing application with a feature request and injected bug was ingested; actual workspace files were autonomously modified; the application was tested, typechecked, built, executed in a controlled preview and browser-verified; the baseline failure was diagnosed and repaired through bounded centralized-inference patch generation; and passing execution evidence plus reviewed-change/deployment handoff artifacts were produced without production deployment or unrestricted shell access.
