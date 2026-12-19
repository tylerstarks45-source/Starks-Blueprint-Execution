# Phase 44 Browser Token and Storage Evaluation

## Scope

This evaluation covers three distinct storage surfaces:

1. Backend browser-intelligence/browser-agent execution.
2. Signed-in web application authentication state.
3. Non-sensitive UI preferences, referral attribution and continuity metadata.

It does not claim production identity assurance, and it does not redesign the frontend. Replit remains responsible for the later signed-in frontend redesign.

## Backend browser workflow storage

The backend browser-intelligence workflow path is ephemeral. Phase 44 review found no `storageState`, `cookies`, `localStorage` or `sessionStorage` persistence in `artifacts/api-server/src/lib/browser`, `artifacts/api-server/src/lib/browser-intelligence` or the browser workflow routes. A workflow executes bounded actions, closes evidence/state with the run, and does not reuse a cookie jar as implicit authority.

External-account sign-in is instead represented by explicitly authorized credential references constrained by host and business scope. Raw credential material in browser workflow payloads is rejected. Screenshots and page output are evidence, not bearer tokens. CAPTCHA, MFA, paywall and provider-restriction bypass remain prohibited.

## Signed-in web authentication storage

The existing signed-in web application stores the bearer token and cached user model in `localStorage` under `sbep_auth_token` and `sbep_auth_user`. This is compatible with the current single-page application because API calls explicitly attach `Authorization: Bearer ...` and there is not yet an HttpOnly cookie session contract.

Security properties already present before Phase 44:

- Tokens are signed server-side and expire after 7 days.
- `requireAuthActive`/active-caller verification checks the token signature, account active state and database `tokenVersion`; a revoked or stale token is rejected even before JWT expiry.
- The web app optimistically renders cached state but re-verifies it with `/api/auth/me` and clears invalid local state.
- Logout is a server-side revocation endpoint at `POST /api/auth/logout` that increments `tokenVersion`.

Phase 44 compatibility-preserving improvement made:

- Web logout now makes a best-effort call to `POST /api/auth/logout` before local cleanup, so a copied bearer token is revoked server-side when the network is available. Local logout still completes if the network is unavailable; the next backend use of an unrevoked copied token remains bounded by JWT expiry and server checks, so this improvement does not falsely claim offline revocation.

Residual risk:

- Any successful XSS in the signed-in web origin can read `localStorage` tokens while they are valid. This is inherent to browser-storage bearer-token design.
- CSP and cross-origin opener restrictions are currently disabled or relaxed because the API serves user-generated/OAuth-compatible pages. This increases the importance of XSS prevention, output encoding and future CSP hardening.
- `sbep_auth_user` is cached identity/UI state, not authority. Backend authorization remains authoritative.
- Other localStorage/sessionStorage entries reviewed are UI preferences, business/workspace selection, voice preferences, device continuity metadata, referral attribution or conversation continuity; they are not credential encryption keys or provider secrets. The mobile continuity/auth storage uses platform browser storage where present and carries the same bearer-token residual model.
- A future HttpOnly, Secure, SameSite cookie session plus CSRF contract would reduce token readability by XSS, but it is not compatibility-preserving to introduce unilaterally in this backend phase because every signed-in API/WebSocket/device continuity flow currently expects bearer-token behavior.

## Compatibility-preserving launch guidance

- Keep server-side active-account and `tokenVersion` verification mandatory; never trust JWT contents or cached user objects alone.
- Use HTTPS/HSTS in production so bearer tokens are not exposed in transit.
- Clear local auth state on authentication failure and use server-side logout whenever network is available.
- Do not store provider secrets, credential encryption keys, device enrollment secrets or checkout/payment secrets in browser storage.
- Before public launch, consider a controlled migration to HttpOnly Secure SameSite cookies plus CSRF protection, or explicitly accept the bearer-token/localStorage residual risk in the launch security review.
- Replit's signed-in frontend redesign must not weaken this boundary or introduce additional token copies.
