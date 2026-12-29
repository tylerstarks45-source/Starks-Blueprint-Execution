# Owner-controlled encrypted offline preservation procedure — Phase 01C

This is a procedure proposal only. No sensitive artifact has been transferred, duplicated into another service, or preserved by engineering as part of Phase 01C. Owner approval of the destination and key-management procedure is required before execution.

## Required artifacts

Preserve only the minimum approved set, expected to include:

- `attached_assets/horizons-export-c23c9050-cfff-41bf-82a4-af121e0b4678_1780345572841.zip`
- `horizons-reference/app.tar.gz`
- `horizons-reference/apps/pocketbase/pb_data/data.db`
- `horizons-reference/apps/pocketbase/pb_data/auxiliary.db`
- Any credential-bearing migration or documentation artifact the owner explicitly elects to preserve before active-source cleanup.

Do not preserve broad unrelated source trees or duplicate artifacts into additional cloud services.

## Encryption and key custody

1. Owner chooses the offline destination, such as owner-controlled encrypted removable media or an owner-controlled encrypted volume.
2. Use a modern authenticated encryption tool with a strong owner-generated passphrase or key. The key/passphrase must remain owner-controlled and must not be stored in Git, Replit, Devin, chat, CI, or the same unencrypted location as the data.
3. Record only non-sensitive metadata: artifact path, byte size, SHA-256, preservation date, encryption tool/version, and operator/owner approver.
4. Do not include raw credential values in metadata, filenames, logs, reports, or chat.

## Verification procedure

1. Before encryption, compute SHA-256 for each approved artifact and store hashes in a non-sensitive manifest.
2. Create the encrypted container/archive at the owner-approved destination.
3. Verify container integrity using the encryption tool's validation or decryption test mode.
4. Perform a controlled decryption/recovery test to a temporary owner-controlled location outside Git.
5. Recompute SHA-256 on recovered files and compare each hash with the manifest.
6. Record only pass/fail, hash equality, file counts, sizes, and timestamps. Do not print file contents.
7. Securely remove temporary decrypted recovery copies after verification using the operating system's appropriate secure deletion/normal deletion plus encrypted-volume protection model.

## Retention and disposal

- Retain only as long as legally/operationally necessary for security investigation, account recovery, audit, or migration verification.
- Owner decides the retention period and disposal date.
- Secure disposal should destroy encrypted copies and invalidate/destroy owner keys according to the owner's key-custody procedure.
- Do not destroy the only preservation copy until active-source cleanup and any required investigation are complete.

## Preventing accidental recommitment

- Keep encrypted and decrypted preservation data outside the repository and outside any directory served by the application.
- The merged `.gitignore` blocks common runtime DB, archive, backup, environment, and key shapes, but this does not replace review.
- Before any commit, run `python scripts/security/scan_secrets.py --staged --fail-on any` or the PR diff scanner.
- Artifact distribution must use `scripts/security/package_artifact.py` so sensitive filenames/content fail closed.
- Never rename sensitive artifacts to bypass scanner or ignore rules.

## Approval boundary

Engineering awaits owner approval of: destination, encryption tool, key custody, retention period, exact artifact list, recovery witness/operator, and disposal expectations. Destructive active-source cleanup remains unauthorized until those approvals and rotation prerequisites are complete.
