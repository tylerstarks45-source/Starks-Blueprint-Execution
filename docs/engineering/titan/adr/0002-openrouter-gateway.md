# ADR 0002: OpenRouter remains the inference gateway

## Status

Accepted for Project TITAN Phase 23; enforcement evidence is completed in later phases.

## Context

Project TITAN states that OpenRouter remains the exclusive approved AI model inference gateway. The existing system already has centralized OpenRouter infrastructure, model chains, streaming, media helpers, usage records and credit accounting, but static inventory alone cannot prove every invocation path or provider exception.

## Decision

OpenRouter is a separate architecture domain. ASH, research, media and any future OMEGA subsystem must consume the centralized gateway or an explicitly documented authenticated exception. Raw provider transport must not be copied into domain services or routes.

## Consequences

- model routing, fallback policy, cost accounting and credential protection have one architectural owner;
- documented exceptions must remain explicit and testable;
- Phase 26 must upgrade the inventory from static indicators to import-graph/runtime evidence and complete accounting/failure-recovery verification;
- catalog references to provider keys are not treated as model inference evidence.

## Enforcement boundary in Phase 23

The Phase 23 verifier currently prevents OpenRouter gateway modules from importing Express route modules. It does not claim complete OpenRouter compliance across all call sites; that stronger claim belongs to Phase 26.
