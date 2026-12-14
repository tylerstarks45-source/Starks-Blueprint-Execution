import { eq, sql } from "drizzle-orm";
import {
  affiliateLinksTable,
  blueprintCategoriesTable,
  blueprintsTable,
  db,
  skillsTable,
  toolCategoriesTable,
  toolsTable,
} from "@workspace/db";
import {
  blueprintCategorySeeds,
  blueprintSeeds,
  skillSeeds,
  toolCategorySeeds,
  toolSeeds,
} from "./catalog-seed-data";
import { logger } from "./logger";

function extractCampaign(url: string): string | null {
  const match = url.match(/(?:aff|via|ref|fpr|fp_ref|partnerKey|red|gr_pk|atp|sa)=([^&#/]+)/i);
  return match?.[1] ?? null;
}

async function seedCategories() {
  const existingToolCategories = await db.select().from(toolCategoriesTable);
  const toolCategoryByName = new Map(existingToolCategories.map((category) => [category.name, category.id]));
  for (const category of toolCategorySeeds) {
    if (!toolCategoryByName.has(category.name)) {
      const [row] = await db.insert(toolCategoriesTable).values(category).returning();
      toolCategoryByName.set(category.name, row.id);
    }
  }

  const existingBlueprintCategories = await db.select().from(blueprintCategoriesTable);
  const blueprintCategoryByName = new Map(existingBlueprintCategories.map((category) => [category.name, category.id]));
  for (const category of blueprintCategorySeeds) {
    if (!blueprintCategoryByName.has(category.name)) {
      const [row] = await db.insert(blueprintCategoriesTable).values(category).returning();
      blueprintCategoryByName.set(category.name, row.id);
    }
  }

  return { toolCategoryByName, blueprintCategoryByName };
}

async function seedTools(toolCategoryByName: Map<string, number>) {
  const existingTools = await db.select().from(toolsTable);
  const toolByName = new Map(existingTools.map((tool) => [tool.name, tool]));
  let inserted = 0;
  let updated = 0;

  for (const seed of toolSeeds) {
    const seedLinks = seed as { affiliate_link?: string; cta_link?: string };
    const link = seedLinks.affiliate_link || seedLinks.cta_link || null;
    const values = {
      categoryId: toolCategoryByName.get(seed.category) ?? toolCategoryByName.get("AI Tools") ?? null,
      name: seed.name,
      description: seed.description ?? null,
      affiliateLink: link,
      signupUrl: link,
    };

    const existing = toolByName.get(seed.name);
    let toolId: number;
    if (existing) {
      await db.update(toolsTable).set(values).where(eq(toolsTable.id, existing.id));
      toolId = existing.id;
      updated++;
    } else {
      const [row] = await db.insert(toolsTable).values({ ...values, activeStatus: true }).returning({ id: toolsTable.id });
      toolId = row.id;
      inserted++;
    }

    if (link) {
      const [existingLink] = await db
        .select()
        .from(affiliateLinksTable)
        .where(eq(affiliateLinksTable.toolId, toolId))
        .limit(1);
      const linkValues = { toolId, url: link, campaign: extractCampaign(link) };
      if (existingLink) {
        await db.update(affiliateLinksTable).set(linkValues).where(eq(affiliateLinksTable.id, existingLink.id));
      } else {
        await db.insert(affiliateLinksTable).values({ ...linkValues, active: true });
      }
    }
  }

  return { inserted, updated };
}

async function seedSkills() {
  const existingSkills = await db.select().from(skillsTable);
  const skillBySlug = new Map(existingSkills.map((skill) => [skill.slug, skill]));
  let inserted = 0;
  let updated = 0;

  for (const seed of skillSeeds) {
    const values = {
      slug: seed.slug,
      name: seed.name,
      category: seed.category,
      description: seed.description,
      keywords: [...seed.keywords],
      systemPromptAddition: seed.systemPromptAddition ?? null,
      icon: seed.icon,
      isPlatformExclusive: seed.isPlatformExclusive ?? false,
    };
    const existing = skillBySlug.get(seed.slug);
    if (existing) {
      await db.update(skillsTable).set(values).where(eq(skillsTable.id, existing.id));
      updated++;
    } else {
      await db.insert(skillsTable).values({ ...values, activeStatus: true });
      inserted++;
    }
  }

  return { inserted, updated };
}

async function seedBlueprints(blueprintCategoryByName: Map<string, number>) {
  const existingBlueprints = await db.select().from(blueprintsTable);
  const blueprintBySlug = new Map(existingBlueprints.map((blueprint) => [blueprint.slug, blueprint]));
  let inserted = 0;
  let updated = 0;

  for (const seed of blueprintSeeds) {
    const values = {
      slug: seed.slug,
      name: seed.name,
      categoryId: blueprintCategoryByName.get(seed.category) ?? null,
      description: seed.description,
      difficulty: seed.difficulty,
      estimatedCost: seed.estimatedCost,
      estimatedTime: seed.estimatedTime,
      estimatedEarnings: null,
      requiredTools: seed.requiredTools,
      setupSteps: seed.setupSteps,
      version: "1.0",
    };
    const existing = blueprintBySlug.get(seed.slug);
    if (existing) {
      await db.update(blueprintsTable).set(values).where(eq(blueprintsTable.id, existing.id));
      updated++;
    } else {
      await db.insert(blueprintsTable).values({
        ...values,
        status: "active",
        source: "platform",
        reviewStatus: "approved",
        priceCredits: 0,
      });
      inserted++;
    }
  }

  return { inserted, updated };
}

export async function ensureCatalogSeed(): Promise<void> {
  const lockRows = await db.execute(sql`select pg_try_advisory_lock(727401) as locked`);
  const locked = Boolean((lockRows.rows[0] as { locked?: boolean } | undefined)?.locked);
  if (!locked) {
    logger.info("catalog seed skipped because another instance holds the seed lock");
    return;
  }

  try {
    const { toolCategoryByName, blueprintCategoryByName } = await seedCategories();
    const tools = await seedTools(toolCategoryByName);
    const skills = await seedSkills();
    const blueprints = await seedBlueprints(blueprintCategoryByName);
    logger.info({ tools, skills, blueprints }, "catalog seed verified");
  } finally {
    await db.execute(sql`select pg_advisory_unlock(727401)`).catch(() => ({ rows: [] }));
  }
}
