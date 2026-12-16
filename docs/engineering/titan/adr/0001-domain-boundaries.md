# ADR 0001: Domain boundaries before code reorganization

## Status

Accepted for Project TITAN Phase 23.

## Context

The backend contains many cohesive capabilities, but large parts of the implementation are route-centric or concentrated in oversized files. A destructive reorganization would risk breaking public routes, background jobs, ASH behavior, migrations and existing evidence without improving user value.

Project TITAN requires clear domains for identity/access, ASH intelligence, OpenRouter, research, memory/knowledge, learning, Empire OS, software engineering, Builder, integrations, browser/computer execution, commerce, acquisition, operations, finance, devices, marketplace, workforce communication and shared runtime infrastructure.

## Decision

Document canonical domain ownership first in `phase23-domain-map.json`, classify every backend lib entry and route file, and enforce only dependency rules that are already correct or made correct by small behavior-preserving extraction. Do not move files merely for cosmetic structure.

## Consequences

Positive:

- later phases have a stable ownership map;
- dependency regressions are machine-checkable;
- compatibility and historical evidence are preserved;
- marketplace and workforce-communication gaps are explicit rather than hidden.

Negative/accepted:

- the map is an architectural target plus current classification, not proof of complete implementation maturity;
- some large files remain oversized until their owning phases can extract them safely;
- route-level domain assignment is approximate where capabilities are still route-centric.

## Alternatives considered

A full immediate package reorganization was rejected because it would be high-risk churn without corresponding behavioral need. Leaving the architecture undocumented was rejected because later TITAN phases require dependable boundaries.
