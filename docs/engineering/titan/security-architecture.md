# Project TITAN Security Architecture

## Identity and tenant isolation

Authentication must verify bearer-token integrity, active account state and tokenVersion. Authorization must then verify ownership or explicit grant for every user, business, workspace, device, credential, integration, mission, financial record and operational artifact.

Tenant isolation is currently enforced primarily in application queries. PostgreSQL Row-Level Security is a Phase 24 evaluation item, not a Phase 23 claim. Until then, domain code must preserve explicit user/business predicates and tests must cover cross-user and cross-business denial.

## Secrets and credentials

- Never commit credentials or write secrets into evidence files.
- Credential references and catalog keys are not proof that a provider is ready.
- Provider credentials must remain server-side and scoped.
- OpenRouter access uses the approved secret path; do not hard-code keys.
- Device enrollment secrets and control sessions must be revocable and expire according to their owning contracts.

## Execution control

Browser, desktop, mobile and computer execution are scoped capabilities. They must be visible, revocable, permission-gated and honestly classified. Current scoped desktop actions are `system_info`, `open_url` and `show_notification`; shell, file, credential, screen, mouse and keyboard control are not implied.

ASH execution must use typed governed tools, not one unrestricted proxy for privileged APIs. Owner-only financial/legal/account actions require explicit approval and truthful status.

## Financial and external side effects

Real-money operations, purchases, transfers, production deployment and public launch require explicit owner authorization. Sandbox/test records must be labeled separately from live settlement or live-provider evidence.

## Logging and error handling

Log structured operational evidence without secrets. Error responses must not leak stack traces, SQL, credentials, tokens or internal provider payloads. Security scanning and dependency review remain open hardening work; do not claim a fresh scan without evidence.
