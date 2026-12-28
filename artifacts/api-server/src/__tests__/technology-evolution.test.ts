import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";
import request from "supertest";
import { inArray } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import app from "../app";
import {
  LIFECYCLE_CATALOG,
  computeOverallMaturity,
  getDeprecationCandidates,
  getEmergingTechnologies,
} from "../lib/technology-evolution/tei-lifecycle-engine";
import { TREND_CATALOG, getTrendLeaders } from "../lib/technology-evolution/tei-trend-engine";
import { VELOCITY_CATALOG, computeVelocityScore } from "../lib/technology-evolution/tei-velocity-engine";
import { ADOPTION_CATALOG, computeCompositeAdoptionScore } from "../lib/technology-evolution/tei-adoption-engine";
import { OUTLOOK_CATALOG } from "../lib/technology-evolution/tei-outlook-engine";
import { generateAllEvolutionRecommendations } from "../lib/technology-evolution/tei-recommendation-engine";
import { declareTechnologyEvolutionExtensionPoints } from "../lib/technology-evolution/tei-extension-points";
import { listExtensionPoints } from "../lib/cognitive-foundation/extension-points";
import {
  EP_TEI_LIFECYCLE_ASSESSED,
  EP_TEI_TREND_TRACKED,
  EP_TEI_VELOCITY_MEASURED,
  EP_TEI_ADOPTION_EVALUATED,
  EP_TEI_OUTLOOK_FORECASTED,
  EP_TEI_RECOMMENDATION_PRODUCED,
  EP_TEI_CHANGE_DETECTED,
  EP_TEI_REBUILD_COMPLETE,
} from "../lib/technology-evolution/types";

const { rebuildMock } = vi.hoisted(() => ({ rebuildMock: vi.fn() }));
vi.mock("../lib/technology-evolution/tei-orchestrator", () => ({
  runEvolutionRebuild: rebuildMock,
}));

const readRoutes = [
  "/api/technology-evolution/lifecycle",
  "/api/technology-evolution/trends",
  "/api/technology-evolution/velocity",
  "/api/technology-evolution/adoption",
  "/api/technology-evolution/outlook",
  "/api/technology-evolution/recommendations",
  "/api/technology-evolution/registry",
  "/api/technology-evolution/snapshots",
  "/api/technology-evolution/changes",
];

let userId: number;
let adminId: number;
const token = (sub: number, role: string) => jwt.sign({
  sub,
  email: "",
  role,
  tokenVersion: 1,
}, process.env["SESSION_SECRET"]!);

beforeAll(async () => {
  const stamp = Date.now();
  const users = await db.insert(usersTable).values([
    { email: `evolution_user_${stamp}@test.internal`, role: "USER", membershipStatus: "active", membershipTier: "starter" },
    { email: `evolution_admin_${stamp}@test.internal`, role: "ADMIN", membershipStatus: "active", membershipTier: "starter" },
  ]).returning({ id: usersTable.id });
  userId = users[0]!.id;
  adminId = users[1]!.id;
});

afterAll(async () => {
  rebuildMock.mockReset();
  if (userId && adminId) await db.delete(usersTable).where(inArray(usersTable.id, [userId, adminId]));
});

describe("EVOLUTION deterministic catalog and calculations", () => {
  it("declares eight reserved extension points without active consumers", () => {
    const expectedIds = [
      EP_TEI_LIFECYCLE_ASSESSED,
      EP_TEI_TREND_TRACKED,
      EP_TEI_VELOCITY_MEASURED,
      EP_TEI_ADOPTION_EVALUATED,
      EP_TEI_OUTLOOK_FORECASTED,
      EP_TEI_RECOMMENDATION_PRODUCED,
      EP_TEI_CHANGE_DETECTED,
      EP_TEI_REBUILD_COMPLETE,
    ];
    declareTechnologyEvolutionExtensionPoints();
    const registered = new Map(listExtensionPoints().map((point) => [point.id, point]));

    expect(expectedIds).toHaveLength(8);
    for (const id of expectedIds) {
      expect(registered.get(id)).toBeTruthy();
      expect(registered.get(id)?.extensions).toEqual([]);
    }
  });

  it("keeps all five source catalogs aligned across 55 unique technologies", () => {
    const catalogs = [LIFECYCLE_CATALOG, TREND_CATALOG, VELOCITY_CATALOG, ADOPTION_CATALOG, OUTLOOK_CATALOG];
    const referenceKeys = LIFECYCLE_CATALOG.map((entry) => entry.technologyKey).sort();

    expect(referenceKeys).toHaveLength(55);
    expect(new Set(referenceKeys).size).toBe(55);
    for (const catalog of catalogs.slice(1)) {
      expect(catalog).toHaveLength(55);
      expect(new Set(catalog.map((entry) => entry.technologyKey)).size).toBe(55);
      expect(catalog.map((entry) => entry.technologyKey).sort()).toEqual(referenceKeys);
    }
  });

  it("computes bounded maturity, velocity, adoption and recommendation results deterministically", () => {
    for (const lifecycle of LIFECYCLE_CATALOG) {
      const score = computeOverallMaturity(lifecycle);
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(1);
    }
    for (const velocity of VELOCITY_CATALOG) {
      const score = computeVelocityScore(velocity);
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(1);
    }
    for (const adoption of ADOPTION_CATALOG) {
      const score = computeCompositeAdoptionScore(adoption);
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(1);
    }

    expect(getDeprecationCandidates(LIFECYCLE_CATALOG)).toEqual(
      getDeprecationCandidates([...LIFECYCLE_CATALOG]),
    );
    expect(getEmergingTechnologies(LIFECYCLE_CATALOG).length).toBeGreaterThan(0);
    expect(getTrendLeaders(TREND_CATALOG)).toEqual(getTrendLeaders([...TREND_CATALOG]));

    const first = generateAllEvolutionRecommendations(
      LIFECYCLE_CATALOG,
      TREND_CATALOG,
      OUTLOOK_CATALOG,
      ADOPTION_CATALOG,
    );
    const second = generateAllEvolutionRecommendations(
      LIFECYCLE_CATALOG,
      TREND_CATALOG,
      OUTLOOK_CATALOG,
      ADOPTION_CATALOG,
    );
    expect(first).toEqual(second);
    expect(first.length).toBeLessThanOrEqual(25);
    expect(new Set(first.map((row) => `${row.technologyKey}:${row.recommendationType}`)).size).toBe(first.length);
    for (const recommendation of first) {
      expect(recommendation.confidence).toBeGreaterThanOrEqual(0);
      expect(recommendation.confidence).toBeLessThanOrEqual(1);
      expect(recommendation.title.length).toBeGreaterThan(0);
    }
  });
});

describe("EVOLUTION route authorization", () => {
  it("keeps all read routes administrator-only and accepts the shared ADMIN role", async () => {
    for (const path of readRoutes) {
      expect((await request(app).get(path)).status, `${path} anonymous`).toBe(401);
      expect((await request(app).get(path).set("Authorization", `Bearer ${token(userId, "USER")}`)).status, `${path} user`).toBe(403);
      expect((await request(app).get(path).set("Authorization", `Bearer ${token(adminId, "ADMIN")}`)).status, `${path} ADMIN`).toBe(200);
    }
  });

  it("starts an authorized rebuild while rejecting ordinary users", async () => {
    rebuildMock.mockResolvedValue(undefined);
    const forbidden = await request(app)
      .post("/api/technology-evolution/evolution/rebuild")
      .set("Authorization", `Bearer ${token(userId, "USER")}`);
    expect(forbidden.status).toBe(403);
    expect(rebuildMock).not.toHaveBeenCalled();

    const accepted = await request(app)
      .post("/api/technology-evolution/evolution/rebuild")
      .set("Authorization", `Bearer ${token(adminId, "ADMIN")}`);
    expect(accepted.status).toBe(202);
    expect(rebuildMock).toHaveBeenCalledExactlyOnceWith("admin_manual");
  });
});
