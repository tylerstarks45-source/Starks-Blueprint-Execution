/** Visual component framework catalog and operations are not public. */
import { describe, expect, it } from "vitest";
import request from "supertest";
import app from "../app";

describe("visual component framework authentication", () => {
  it("rejects anonymous access", async () => {
    for (const path of [
      "/api/components",
      "/api/components/families",
      "/api/components/tokens",
      "/api/components/registry",
      "/api/components/usage",
      "/api/components/diagnostics",
      "/api/components/search?q=button",
      "/api/components/snapshots",
      "/api/components/accessibility",
      "/api/components/semantic",
    ]) {
      const res = await request(app).get(path);
      expect(res.status, path).toBe(401);
    }
  });
});
