import { randomBytes } from "node:crypto";
import { defineConfig } from "vitest/config";

const sessionSecret = process.env["CONVERGENCE_TEST_SESSION_SECRET"] ?? randomBytes(32).toString("hex");
const credentialEncryptionKey = process.env["CONVERGENCE_TEST_CREDENTIAL_ENCRYPTION_KEY"] ?? randomBytes(32).toString("hex");
const openRouterFixture = process.env["CONVERGENCE_TEST_OPENROUTER_API_KEY"] ?? `fixture-${randomBytes(16).toString("hex")}-not-provider-access`;

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "src/__tests__/worker-process-isolated.test.ts",
      "src/__tests__/tei-orchestrator-isolated.test.ts",
    ],
    testTimeout: 45_000,
    hookTimeout: 20_000,
    env: {
      SESSION_SECRET: sessionSecret,
      CREDENTIAL_ENCRYPTION_KEY: credentialEncryptionKey,
      OPENROUTER_API_KEY: openRouterFixture,
      CONVERGENCE_TEST_SESSION_SECRET: sessionSecret,
      CONVERGENCE_TEST_CREDENTIAL_ENCRYPTION_KEY: credentialEncryptionKey,
      CONVERGENCE_TEST_OPENROUTER_API_KEY: openRouterFixture,
    },
  },
});
