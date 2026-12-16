# Project TITAN API Standards

## Transport responsibilities

Every route must make these concerns explicit:

1. authentication and active-account verification;
2. authorization and ownership verification;
3. input validation with Zod or an equivalent schema validator;
4. domain-service invocation;
5. output serialization;
6. appropriate HTTP status and error shape.

Do not trust client-supplied `userId`, `businessId`, system-instance ownership, device ownership or credential ownership. Resolve and verify them server-side.

## Validation

- Validate bodies, params and query input before use.
- Reject unknown or malformed identifiers instead of coercing them into broad access.
- Use shared generated schemas where they are accurate; route-local schemas are acceptable while generated-contract drift remains documented.
- Validate enum values and bounded numeric ranges before persistence or external calls.

## Errors

- Do not expose secrets, stack traces, SQL, provider payloads or internal configuration in client errors.
- Use 400 for validation, 401 for unauthenticated, 403 for unauthorized, 404 for missing/inaccessible owned resources, 409 for state conflicts, 429 for rate limits and 5xx for unexpected server failure.
- Log enough structured context server-side to diagnose the failure without logging credentials.

## Naming and compatibility

- Existing public route paths are compatibility contracts. Do not rename them casually.
- `/api/ash/*` compatibility rewrites must remain intact unless a documented migration preserves clients.
- Native ASH tool names use lower snake_case.
- Idempotency is required for operations that can be retried by users, workers or connectors.

## Evidence

New or changed endpoints require regression coverage appropriate to their risk. A route count, OpenAPI entry or catalog entry is not evidence of execution. Evidence must distinguish unit, isolated integration, sandbox, live-provider and production verification.
