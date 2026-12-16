# Project TITAN Contribution Standards

## Before coding

Read the phase directive, existing evidence and owning domain map. Preserve existing functionality. Do not create competing implementations of ASH, Executive Brain, memory, ledger, credential vault, task queue or approval infrastructure.

## Pull request expectations

Each PR must state:

- what changed and why;
- what existing functionality was reused;
- what new behavior or documentation was added;
- exact validation commands and results;
- what remains unverified;
- deployment, database, financial and provider impact.

Do not claim 100% completion without corresponding evidence. Do not hide blockers. Do not mix unrelated refactors into a phase PR.

## Code standards

- Prefer minimal, focused edits and existing conventions.
- Use existing libraries and shared infrastructure before adding dependencies.
- Keep comments sparse and useful.
- Do not commit credentials, generated dependency trees, local temporary files or nonfunctional plans.
- Preserve compatibility unless the phase explicitly includes a migration contract.

## Architecture standards

New server code must respect the layer contract: routes for transport, domain services for business logic, `lib/db` for persistence, adapters for provider protocols and shared runtime for cross-cutting execution infrastructure. Add or tighten dependency guards only when they are true and reproducible.

## Evidence standards

Static counts are inventory, not execution proof. Sandbox tests are not live-provider verification. Credential existence is not readiness. Financial outcomes must never be guaranteed or fabricated. Acceptance statements must name their scope.
