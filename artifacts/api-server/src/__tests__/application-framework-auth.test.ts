/** Application framework catalog and operational endpoints are not public. */
import { describe, expect, it } from "vitest";
import request from "supertest";
import app from "../app";

describe("application framework authentication", () => {
  it("rejects anonymous catalog and operational access", async () => {
    for (const path of [
      "/api/applications",
      "/api/applications/pages",
      "/api/applications/widgets",
      "/api/applications/services",
      "/api/applications/registry",
      "/api/applications/health",
      "/api/applications/search?q=test",
      "/api/applications/snapshots",
      "/api/applications/diagnostics",
      "/api/applications/capabilities",
    ]) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(401);
    }
  });
});
