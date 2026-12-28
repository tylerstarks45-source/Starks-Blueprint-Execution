import { configDefaults, defineConfig } from "vitest/config";
import crypto from "crypto";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/__tests__/**/*.test.ts"],
    exclude: [
      ...configDefaults.exclude,
      "src/__tests__/worker-process-isolated.test.ts",
      "src/__tests__/tei-orchestrator-isolated.test.ts",
    ],
    testTimeout: 30000,
    hookTimeout: 30000,
    env: {
      SESSION_SECRET: "test-jwt-signing-secret-used-only-in-automated-tests-32chars",
      CREDENTIAL_ENCRYPTION_KEY: crypto.randomBytes(32).toString("hex"),
      AI_RATE_LIMIT_PER_MINUTE: "100000",
    },
  },
});
