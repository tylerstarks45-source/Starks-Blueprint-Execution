# Final backend candidate and dependency chain

This document is the Phase 15 source of truth for selecting the cumulative backend candidate. It does **not** authorize production deployment, live provider configuration or public launch.

## Candidate selection

- Repository: `tylerstarks45-source/Starks-Blueprint-Execution`
- Candidate branch: `devin/1796789400-phase15-handoff`
- Integration command that must be run at handoff time:

```bash
git fetch origin devin/1796789400-phase15-handoff
git rev-parse origin/devin/1796789400-phase15-handoff
```

A commit cannot contain its own hash. The authoritative candidate SHA is therefore the branch head printed by the command above at integration time, not a copied value in this file. Record that full SHA in the deployment/acceptance record before testing.

Phase 14 was validated at code revision `d9ead21d770b5c00464c6c7d79df819283adb948`; its acceptance-evidence commit was `e54394a53a0cf5c399562440259964aae36aea4b`. Phase 15 adds the handoff package plus three reproducibility repairs found during clean-checkout validation: cross-platform optional dependency lockfile repair, LF normalization for generated API clients, and deterministic generated-factory test process cleanup on Windows. The Phase 15 validated code revision is `e7c49e1b2a4e7f572f6edf39d176865c63d1cb9d`; the full clean-checkout gates were rerun on that revision. Any non-documentation code change after that revision invalidates this validation and requires the full gates to be rerun.

## Exact pull-request dependency chain

The cumulative candidate is the top of this ordered chain. Every lower branch is an ancestor of the next branch; do not reorder or merge around a failed gate.

| Order | PR | Phase | Branch | Recorded branch head when authored | Validated code revision |
| ---: | ---: | --- | --- | --- | --- |
| 1 | #47 | P0/P1 architecture and safety | `devin/1796171000-unified-backend-program` | `b596cf5163b5de9410ab48f758a888d83c036a4b` | `84aeb480066f367a37edd6f90467f5a2966f7d77` |
| 2 | #48 | P2 Executive Brain composition | `devin/1796580000-phase2-executive-brain` | `afaef6d7d600130f26ed3d625aecf06cedf35ce4` | `b67ebad2dffd8445f614583db1e819259cc0fd53` |
| 3 | #49 | P3 knowledge retrieval/memory | `devin/1796749784-phase3-knowledge-memory` | `7ccc5d338122a5c7120f933eb59eac24916b0e8b` | `3834047a1522348963ec6a43edcf5b2b6f5134c7` |
| 4 | #50 | P4 provider contracts | `devin/1796760000-phase4-provider-contracts` | `ebe7a51ac7ea149c5f3eb830288c273cccf48e23` | `42609ae9fbbf99c43db54a80acf6d57df7995612` |
| 5 | #51 | P5 extension system | `devin/1796762400-phase5-extension-system` | `f895167c2670e4e4aa6bd2558e88323ae77f0f0f` | `3f5bebf00ade5a0cbe1bd8e5c29006781628eec0` |
| 6 | #52 | P6 workspace aggregation | `devin/1796762844-phase6-workspace` | `55a802b58fa510dd6b98d084bdb24834232a822f` | `bc6ec460ceb7ea2b14303a33432fac52b5087ff5` |
| 7 | #53 | P7 software factory | `devin/1796765878-phase7-factory` | `a8ce4a9a3ade3d1c09225dbaaed085ee3a3bea6a` | `11d495ffa1bffa880c01c4a33a9502ee4906ab11` |
| 8 | #54 | P8 commerce lifecycle | `devin/1796770675-phase8-commerce` | `af56541ffeb2c4a24e77d454682c3fbdc3c9e5e7` | `378edc09cace48850c7d9b313261f75ba01f9701` |
| 9 | #55 | P9 acquisition lifecycle | `devin/1796777802-phase9-acquire` | `a55f912ed7efa4e06bb8baf22ddb8c097f0ac2e2` | `e99c53c6dbbd1570e7f990aa3a7d6e668432acb5` |
| 10 | #56 | P10 operations lifecycle | `devin/1796801000-phase10-operate` | `f81c2cc3ee59beda7315399ec65e0555eb74fe2b` | `195b401ac5ee914f8be7fb28fcf2de898f58ed78` |
| 11 | #57 | P11 learning lifecycle | `devin/1796783427-phase11-learn` | `c16d5d821d2e5ed74e35384f16cf3158ec9076f6` | `8a3f08712f02a540e2aff83b257b5bd4e29af825` |
| 12 | #58 | P12 economy lifecycle | `devin/1796785300-phase12-economy` | `115d53344d503d1075fa585f0c224e8ca936d3a2` | `09ef6d6410912ebd513d3745c33c51ce9bf068b5` |
| 13 | #59 | P13 device lifecycle | `devin/1796786400-phase13-devices` | `2dfc70f0defa3a622fddf9660cb4da4251cc0600` | `1873c18fbb1e19d13edee64ed2c6c3bbac413f9e` |
| 14 | #60 | P14 cumulative regression | `devin/1796786600-phase14-regress` | `e54394a53a0cf5c399562440259964aae36aea4b` | `d9ead21d770b5c00464c6c7d79df819283adb948` |
| 15 | #61 | P15 handoff | `devin/1796789400-phase15-handoff` | resolve at integration time | `e7c49e1b2a4e7f572f6edf39d176865c63d1cb9d` |

Verify ancestry locally before use:

```bash
git fetch origin
for sha in \
  b596cf5163b5de9410ab48f758a888d83c036a4b \
  afaef6d7d600130f26ed3d625aecf06cedf35ce4 \
  7ccc5d338122a5c7120f933eb59eac24916b0e8b \
  ebe7a51ac7ea149c5f3eb830288c273cccf48e23 \
  f895167c2670e4e4aa6bd2558e88323ae77f0f0f \
  55a802b58fa510dd6b98d084bdb24834232a822f \
  a8ce4a9a3ade3d1c09225dbaaed085ee3a3bea6a \
  af56541ffeb2c4a24e77d454682c3fbdc3c9e5e7 \
  a55f912ed7efa4e06bb8baf22ddb8c097f0ac2e2 \
  f81c2cc3ee59beda7315399ec65e0555eb74fe2b \
  c16d5d821d2e5ed74e35384f16cf3158ec9076f6 \
  115d53344d503d1075fa585f0c224e8ca936d3a2 \
  2dfc70f0defa3a622fddf9660cb4da4251cc0600 \
  e54394a53a0cf5c399562440259964aae36aea4b
  do git merge-base --is-ancestor "$sha" origin/devin/1796789400-phase15-handoff || exit 1
done
```

## Backend evidence ledger

Phase acceptance records live in `docs/engineering/unified-program/`:

- `phase0-validation.json` through `phase15-validation.json` record phase-scoped evidence and limits.
- `phase-ledger.json` is the authoritative machine-readable phase status ledger.
- `phase14-regression-matrix.json` maps all 50 original business records, scenarios A–L, revenue streams R01–R26, eight lifecycle families and quality gates to controlled evidence.
- `verify.py`, `verify-phase14.py` and `verify-phase15.py` are deterministic structural verifiers; they do not replace runtime tests.

The final Phase 14 full API regression passed 92 files with 524 tests passing and 5 skipped; its backup/restore drill restored 635 tables and 17,346 rows identically. The final Phase 15 clean-checkout reproduction at `e7c49e1b2a4e7f572f6edf39d176865c63d1cb9d` also passed 92 files with 524 tests passing and 5 skipped, and its quiescent backup/restore drill restored 635 tables and 1,906 rows identically. These are controlled backend results, not live provider or production acceptance.

## Non-claims that must survive handoff

1. External provider/live acceptance remains independent and unverified.
2. No live Stripe settlement, live ads/social platform acceptance, live supplier execution, real custody or production provider synchronization is claimed.
3. Treasury/wallet behavior is simulation-only and must not dispatch live transfers.
4. R26 remains blocked because its source specification is unavailable.
5. Physical mobile validation, signed native desktop/mobile releases, production local-control executors and owner-verified real Unreal assets are external/client work.
6. Frontend/Replit integration, production deployment, live provider configuration, final public acceptance and authorized public launch remain owner-gated work.
7. Projected income-stream estimates are estimates, never verified financial outcomes.
