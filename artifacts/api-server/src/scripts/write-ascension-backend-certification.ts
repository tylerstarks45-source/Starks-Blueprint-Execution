import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.DATABASE_URL ??= "postgresql://certification_fixture:certification_fixture@127.0.0.1:1/certification_fixture";
process.env.SESSION_SECRET ??= "certification-fixture-not-a-runtime-secret";
process.env.CREDENTIAL_ENCRYPTION_KEY ??= "certification-fixture-not-a-runtime-secret";
process.env.OPENROUTER_API_KEY ??= "certification-fixture-not-provider-access";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../../../..");
const { buildAscensionBackendCertification } = await import("../lib/ascension-certification/index");
const certification = buildAscensionBackendCertification();
const outputPath = path.join(repoRoot, "docs/engineering/ascension/phase24/ascension-backend-certification.json");
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(certification, null, 2)}\n`);
console.log(`wrote ${path.relative(repoRoot, outputPath)}`);
