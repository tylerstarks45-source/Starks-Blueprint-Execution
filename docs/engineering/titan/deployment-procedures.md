# Project TITAN Deployment Procedures

## Environments

- **Local/isolated validation:** disposable Docker PostgreSQL plus workspace builds/tests. This is the default for implementation verification.
- **Replit development workspace:** source synchronization and development runtime validation only. Preserve Replit publish metadata commits; never reset them without a verified backup.
- **Production/public deployment:** outside Phase 23 authorization. No production mutation, real-money activation or public launch is implied.

## Standard validation sequence

1. Ensure the working tree is clean and based on the accepted baseline.
2. Apply migrations to a disposable database.
3. Run migration verification and record exact counts.
4. Run structural architecture verification.
5. Run root typecheck.
6. Run API build and regression tests.
7. Run web build.
8. Run mobile typecheck with independent workspace mode.
9. Check desktop control-agent syntax when affected.
10. Record exact pass/fail/skip counts and limitations in phase validation evidence.

## Migration procedure

Never falsify migration history. Apply canonical migrations in order to an isolated database before considering production reconciliation. Production discrepancies belong to Phase 24 and require direct evidence, backup/rollback planning and explicit authorization before mutation.

## Replit synchronization

Before assuming source parity, compare commit, tree diff and status. A Replit publish commit can be ahead while tree-identical; that is metadata, not source divergence. Treat Replit Agent statements as unverified until independently checked.

## Release checkpoint

Every phase must identify the commit it started from, the commit/PR that merged it, rollback impact, database impact and deployment impact. Additive documentation/tooling phases have simple rollback; runtime/migration phases require stronger recovery evidence.
