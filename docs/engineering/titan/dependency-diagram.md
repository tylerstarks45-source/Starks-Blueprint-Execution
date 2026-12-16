# Phase 23 Dependency Diagram

```mermaid
flowchart TB
  subgraph Clients
    Web[Web client]
    Mobile[Mobile client]
    Desktop[Desktop/control client]
  end

  subgraph Transport[HTTP transport]
    Routes[Express route modules]
  end

  subgraph Domains[Domain services]
    Identity[Identity and access]
    ASH[ASH intelligence]
    Empire[Empire OS]
    Builder[Builder]
    Factory[Software engineering]
    Commerce[Commerce]
    Acquisition[Acquisition]
    Operations[Operations]
    Finance[Finance]
    Marketplace[Marketplace]
    Workforce[Workforce communication]
    Browser[Browser execution]
    Computer[Computer execution]
    Devices[Devices]
    Research[Research]
    Memory[Memory and knowledge]
    Learning[Learning]
  end

  subgraph Adapters[External adapters]
    Integrations[Universal integrations]
    OpenRouter[OpenRouter gateway]
  end

  subgraph Shared[Shared runtime infrastructure]
    Runtime[Jobs/scheduler/runtime]
    Logging[Logging/serialization/rate limits]
    Approvals[Approval substrate]
  end

  DB[(PostgreSQL/Drizzle lib/db)]

  Web --> Routes
  Mobile --> Routes
  Desktop --> Routes
  Routes --> Identity
  Routes --> Domains
  Domains --> Shared
  Domains --> DB
  Domains --> Integrations
  ASH --> OpenRouter
  Research --> OpenRouter
  Learning --> Memory
  Operations --> Runtime
  Browser --> Runtime
  Computer --> Runtime
  Integrations --> DB
  OpenRouter --> DB
  Runtime --> DB
```

## Reading rules

- Clients never import server internals or persistence.
- HTTP transport may enter domain services; domain services must not import Express route modules.
- Domain services may use shared runtime infrastructure and persistence primitives.
- External provider details belong in adapters, not scattered through business logic.
- OpenRouter is the approved inference gateway. ASH and research consume it rather than direct model-provider transport.
- Shared runtime is a service substrate, not a place to accrete business rules.

## Enforcement

`scripts/audit/verify_phase23_architecture.py` enforces the currently correct edges listed in `phase23-domain-map.json`. Additional edges should be enforced only when the existing codebase already satisfies them or when the same PR performs a behavior-preserving extraction.
