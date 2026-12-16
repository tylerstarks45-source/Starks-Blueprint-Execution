# ADR 0003: Runtime and execution boundaries

## Status

Accepted for Project TITAN Phase 23.

## Context

Runtime jobs, scheduling, browser execution, desktop control, device enrollment and operational orchestration are related but not identical. Treating them as one subsystem would hide important security and reliability boundaries. Existing runtime coordination is also not yet distributed-safe.

## Decision

- Shared runtime infrastructure owns low-level jobs, scheduler primitives, logging, rate limiting, rollout, approvals and health.
- Operations owns business workflow planning, execution orchestration, launch readiness and simulations.
- Browser execution owns scoped browser automation.
- Computer execution owns scoped desktop-control action validation.
- Devices owns enrollment, scopes, lifecycle and assignment.

The first enforcement extraction moves schedule-time calculation out of the HTTP route into `lib/runtime/schedule-time.ts` so runtime code no longer imports transport code.

## Consequences

- Phase 25 can strengthen distributed execution without redefining business operations domains;
- device/desktop/browser consent boundaries remain visible and testable;
- runtime code can be reused by workers without constructing HTTP requests;
- existing limitations remain explicit: no durable multi-worker coordination claim and no unrestricted desktop/mobile control claim.

## Alternatives considered

Leaving the scheduler dependent on the route was rejected because it inverted the layering contract and made HTTP transport a dependency of background execution.
