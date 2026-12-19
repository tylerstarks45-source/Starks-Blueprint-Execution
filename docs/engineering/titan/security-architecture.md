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

Browser, desktop, mobile and computer execution are scoped capabilities. They must be visible, revocable, permission-gated and honestly classified. Phase 37 expanded the backend control plane beyond the original `system_info`, `open_url` and `show_notification` foundation: device capabilities can now include screen viewing/recording, mouse/keyboard control, application launch, file operations, terminal commands, software installation, network access, browser navigation and background/scheduled execution only when the explicit device permission profile grants them. `terminal_command`, `software_installation`, sensitive screen/input control, external account operation and business-scoped use remain constrained by access level, granular grants, allowed applications/folders/domains, business assignments, session state, approvals where required, revocation and emergency stop. No shell, file, credential, screen, mouse or keyboard authority is implied merely by device registration.

Browser workflows are ephemeral and public-navigation constrained. Phase 44 storage review found no backend `storageState`, `cookies`, `localStorage` or `sessionStorage` persistence in the browser-intelligence workflow path; saved external-account sign-in uses explicitly authorized credential references constrained by host and business scope. Raw credential material in workflow payloads is rejected, screenshots are evidence artifacts rather than bearer state, and CAPTCHA/MFA/paywall/provider-restriction bypass is prohibited.

The signed-in web SPA currently stores bearer auth state in browser `localStorage` for compatibility. This is not treated as authority: backend active-account and `tokenVersion` verification remains mandatory, cached identity is server-reverified, and Phase 44 makes logout perform best-effort server-side token revocation before local cleanup. The remaining XSS-readable bearer-token risk is documented in `phase44-browser-token-storage.md`; a future HttpOnly Secure SameSite cookie plus CSRF migration is launch-review work, not an unverified Phase 44 claim.

ASH execution must use typed governed tools, not one unrestricted proxy for privileged APIs. Owner-only financial/legal/account actions require explicit approval and truthful status.

## Financial and external side effects

Real-money operations, purchases, transfers, production deployment and public launch require explicit owner authorization. Sandbox/test records must be labeled separately from live settlement or live-provider evidence.

## Logging and error handling

Log structured operational evidence without secrets. Error responses must not leak stack traces, SQL, credentials, tokens or internal provider payloads. Security scanning and dependency review remain open hardening work; do not claim a fresh scan without evidence.
