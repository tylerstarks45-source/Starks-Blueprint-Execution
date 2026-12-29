# Owner security containment handoff — Phase 01C

This handoff uses service and configuration names only. Never send raw credential values back to engineering. Confirm each item with only: service, secret/configuration name, completion status, completion date, and whether sessions or workspace copies were invalidated.

## Required confirmation checklist

| Item | Owner-controlled action | Acceptable confirmation format |
|---|---|---|
| OpenRouter key / SEC-001 | In the owner-controlled OpenRouter account, revoke/rotate the exposed key, review usage/billing, and install any replacement only in authorized secret storage. | `OpenRouter / OPENROUTER_API_KEY / rotated or revoked / YYYY-MM-DD / replacement installed in approved secret storage: yes-no` |
| SGG admin passwords / SEC-004 | Reset any admin or SUPER_ADMIN password that may match or reuse the historical value in every environment; invalidate privileged sessions. | `SGG admin accounts / password reset complete / YYYY-MM-DD / privileged sessions invalidated: yes-no` |
| `ADMIN_BOOTSTRAP_TOKEN` / SEC-005 | Remove or replace the token in Replit/deployment secret storage; keep bootstrap disabled outside controlled recovery windows; review workspace copies. | `Replit/deployment / ADMIN_BOOTSTRAP_TOKEN / removed or rotated / YYYY-MM-DD / workspace copies removed: yes-no` |
| PocketBase accounts / SEC-002 and SEC-003 | Classify account-shaped records as synthetic, owner-controlled, or real external people; rotate any real or reused passwords; decide what must be preserved. | `PocketBase / account classification complete / YYYY-MM-DD / real external people involved: yes-no-unknown / password rotation complete: yes-no-not-needed` |
| Stripe test-shaped value / SEC-006 | Classify in the Stripe dashboard whether the value is real, reused, or synthetic; rotate/remove if real or uncertain. | `Stripe / STRIPE_SECRET_KEY test value / synthetic-real-reused / rotated or no action / YYYY-MM-DD` |
| Test admin password / SEC-007 | Classify whether it is synthetic or reused; rotate matching account passwords if real or uncertain. | `Test admin password / synthetic-real-reused / rotated or no action / YYYY-MM-DD` |

## Do not do

- Do not paste credential values into Devin, GitHub, Replit comments, reports, or chat.
- Do not test exposed historical credentials against external services.
- Do not assume a key is inactive merely because it is old or absent from current source.
- Do not enable production administrator bootstrap by default.

## Engineering acceptance rule

No finding will be marked rotated, revoked, synthetic, nonfunctional, or resolved until the owner supplies the confirmation above or other legitimate owner-controlled evidence. Scanner containment remains active even after confirmation.
