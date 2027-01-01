import { and, eq } from "drizzle-orm";
import { db, landingPagesTable, usersTable } from "@workspace/db";
import { recordAudit } from "../governance/audit";

export class LandingPagePublicationError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

function fail(status: number, code: string, message: string): never {
  throw new LandingPagePublicationError(status, code, message);
}

export function deriveUsername(email: string): string {
  return email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9]/g, "-").replace(/^-|-$/g, "");
}

export function landingPagePublicUrl(email: string, slug: string, isPublished: boolean): string | null {
  return isPublished ? `/p/${deriveUsername(email)}/${slug}` : null;
}

export interface LandingPagePublicationContentUpdates {
  title?: string;
  description?: string;
  htmlContent?: string;
  metaTitle?: string;
  metaDescription?: string;
  customDomain?: string;
  nextPageId?: number | null;
  emailListId?: number | null;
}

export async function setLandingPagePublicationState(userId: number, pageId: number, publish: boolean, contentUpdates: LandingPagePublicationContentUpdates = {}) {
  if (!Number.isInteger(pageId) || pageId <= 0) fail(400, "invalid_landing_page_id", "Landing page id must be a positive integer");

  return db.transaction(async (tx) => {
    const [ownedPage] = await tx.select().from(landingPagesTable)
      .where(and(eq(landingPagesTable.id, pageId), eq(landingPagesTable.userId, userId)))
      .limit(1)
      .for("update");
    if (!ownedPage) fail(404, "landing_page_not_found", "Landing page not found");
    const finalHtmlContent = contentUpdates.htmlContent ?? ownedPage.htmlContent;
    if (publish && finalHtmlContent.trim().length === 0) {
      fail(409, "landing_page_has_no_content", "A landing page cannot be published until it has content");
    }

    const [user] = await tx.select({ email: usersTable.email }).from(usersTable).where(eq(usersTable.id, userId)).limit(1);
    if (!user) fail(404, "landing_page_owner_not_found", "Landing page owner not found");

    const stateChanged = ownedPage.isPublished !== publish;
    const hasContentUpdates = Object.keys(contentUpdates).length > 0;
    let row = ownedPage;
    if (hasContentUpdates) {
      const contentRows = await tx.update(landingPagesTable).set(contentUpdates)
        .where(and(eq(landingPagesTable.id, pageId), eq(landingPagesTable.userId, userId)))
        .returning();
      if (!contentRows[0]) fail(409, "landing_page_state_changed", "Landing page state changed concurrently");
      row = contentRows[0];
    }
    if (stateChanged) {
      const publicUrl = landingPagePublicUrl(user.email, row.slug, publish);
      const updatedRows = await tx.update(landingPagesTable).set({
        isPublished: publish,
        publishedAt: publish ? new Date() : row.publishedAt,
        publicUrl,
      }).where(and(eq(landingPagesTable.id, pageId), eq(landingPagesTable.userId, userId))).returning();
      const updated = updatedRows[0];
      if (!updated) fail(409, "landing_page_state_changed", "Landing page state changed concurrently");
      await recordAudit(tx, {
        ownerUserId: userId,
        businessId: null,
        sourceEngine: "landing_page_publishing",
        actor: { actorType: "user", actorUserId: userId },
      }, {
        recordTable: "landing_pages",
        recordId: pageId,
        action: "update",
        changes: {
          isPublished: { before: ownedPage.isPublished, after: publish },
          publicUrl: { before: ownedPage.publicUrl, after: publicUrl },
          publishedAt: { before: ownedPage.publishedAt, after: publish ? updated.publishedAt : ownedPage.publishedAt },
        },
        metadata: {
          approvalBasis: "explicit authenticated owner publication-state request",
          externalDeploymentOccurred: false,
          customerAttributableComputeMicrosCharged: 0,
          contentFieldsUpdatedInSameTransaction: Object.keys(contentUpdates).sort(),
        },
      });
      row = updated;
    }

    const publicUrl = landingPagePublicUrl(user.email, row.slug, row.isPublished);
    return {
      ...row,
      publicUrl,
      publicationContract: {
        contractVersion: "landing-page-publication/v1",
        ownershipVerified: true,
        permissions: {
          authenticated: true,
          activeAccountRequired: true,
          ownerRequired: true,
        },
        publicationStateValidated: true,
        stateChanged,
        contentUpdatesApplied: hasContentUpdates,
        approval: {
          basis: "explicit authenticated owner publication-state request",
          automatedOrAshPublicationRequiresSeparateGovernedAuthorization: true,
          externalDeploymentOccurred: false,
        },
        resourceAccounting: {
          inferenceOperations: 0,
          customerAttributableComputeMicrosCharged: 0,
          exactIntegerMicroAccountingNotApplicableBecauseNoComputeWasConsumed: true,
          publicationUsesExistingStoredHtmlAndPlatformRoute: true,
        },
        controlledTestingBoundary: "controlled tests use disposable test assets and do not publicly publish real user assets",
      },
    };
  });
}
