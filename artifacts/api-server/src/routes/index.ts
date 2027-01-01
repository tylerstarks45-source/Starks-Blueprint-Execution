import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import blueprintCategoriesRouter from "./blueprint-categories";
import blueprintsRouter from "./blueprints";
import toolCategoriesRouter from "./tool-categories";
import toolsRouter from "./tools";
import affiliateLinksRouter from "./affiliate-links";
import usersRouter from "./users";
import systemInstancesRouter from "./system-instances";
import buildSessionsRouter from "./build-sessions";
import buildProgressRouter from "./build-progress";
import buildOutputsRouter from "./build-outputs";
import userMemoryRouter from "./user-memory";
import userCredentialsRouter from "./user-credentials";
import openrouterRouter from "./openrouter";
import adminRouter from "./admin";
import notificationsRouter from "./notifications";
import contactRouter from "./contact";
import userToolSelectionsRouter from "./user-tool-selections";
import buildEngineRouter from "./build-engine";
import subscriptionsRouter from "./subscriptions";
import creditsRouter from "./credits";
import adminAiRouter from "./admin-ai";
import dashboardRouter from "./dashboard";
import aiOrchestratorRouter from "./ai-orchestrator";
import skillsRouter from "./skills";
import connectorsRouter from "./connectors";
import runtimeRouter from "./runtime";
import chatSessionsRouter from "./chat-sessions";
import browserAgentRouter from "./browser-agent";
import browserIntelligenceRouter from "./browser-intelligence";
import omegaWorkforceRouter from "./omega-workforce";
import omegaCommunicationRouter from "./omega-communication";
import sggExchangeRouter from "./sgg-exchange";
import secureTransfersRouter from "./secure-transfers";
import visualizationContractsRouter from "./visualization-contracts";
import ashToolsRouter from "./ash-tools";
import mediaBlobsRouter from "./media-blobs";
import commandCenterRouter from "./command-center";
import ashInsightsRouter from "./ash-insights";
import empireRouter from "./empire";
import mediaGenRouter from "./media-gen";
import landingPagesRouter from "./landing-pages";
import userAffiliateLinksRouter from "./user-affiliate-links";
import emailMarketingRouter from "./email-marketing";
import domainsRouter from "./domains";
import publicPagesRouter from "./public-pages";
import scheduledTasksRouter from "./scheduled-tasks";
import revenueProvidersRouter from "./revenue-providers";
import publishingRouter from "./publishing";
import webhooksRouter from "./webhooks";
import abTestsRouter from "./ab-tests";
import referralsRouter from "./referrals";
import clientsRouter from "./clients";
import whiteLabelRouter from "./white-label";
import leaderboardRouter from "./leaderboard";
import researchRouter from "./research";
import developerRouter from "./developer";
import analyticsRouter from "./analytics";
import socialRouter from "./social";
import socialOAuthRouter from "./social-oauth";
import businessesRouter from "./businesses";
import businessHealthRouter from "./business-health";
import businessRecommendationsRouter from "./business-recommendations";
import approvalsRouter from "./approvals";
import ashControlRouter from "./ash-control";
import incomeMissionsRouter from "./income-missions";
import capabilitiesRouter from "./capabilities";
import customIntegrationsRouter from "./custom-integrations";
import venturesRouter from "./ventures";
import launchRouter from "./launch";
import creatorPayoutsRouter from "./creator-payouts";
import monitoringRouter from "./monitoring";
import logsRouter from "./logs";
import executiveBrainRouter from "./executive-brain";
import executiveContextRouter from "./executive-context";
import executiveJudgmentRouter from "./executive-judgment";
import executiveGoalRouter from "./executive-goal";
import executivePlanRouter from "./executive-plan";
import executiveExecutionRouter from "./executive-execution";
import executiveObservationRouter from "./executive-observation";
import executiveReflectionRouter from "./executive-reflection";
import executiveLearningRouter from "./executive-learning";
import executiveGovernanceRouter from "./executive-governance";
import businessGraphRouter from "./business-graph";
import businessAnalysisRouter from "./business-analysis";
import opportunityDiscoveryRouter from "./opportunity-discovery";
import futureSimulationRouter from "./future-simulation";
import decisionIntelligenceRouter from "./decision-intelligence";
import executiveStrategyRouter from "./executive-strategy";
import strategicPlanningRouter from "./strategic-planning";
import capabilityPlanningRouter from "./capability-planning";
import operationalPlanningRouter from "./operational-planning";
import executionOrchestrationRouter from "./execution-orchestration";
import authorityResolutionRouter from "./authority-resolution";
import executionRiskRouter from "./execution-risk";
import executionSimulationRouter from "./execution-simulation";
import workflowExecutionRouter from "./workflow-execution";
import universalExecutionRouter from "./universal-execution";
import adapterFrameworkRouter from "./adapter-framework";
import { capabilityIntelligenceRouter } from "./capability-intelligence";
import { platformInfrastructureRouter } from "./platform-infrastructure";
import { globalTechnologyRouter } from "./global-technology";
import { technologyRelationshipsRouter } from "./technology-relationships";
import { technologyEvolutionRouter } from "./technology-evolution";
import { systemsDynamicsRouter } from "./systems-dynamics";
import { tradeoffIntelligenceRouter } from "./tradeoff-intelligence";
import { portfolioIntelligenceRouter } from "./portfolio-intelligence";
import { priorityIntelligenceRouter } from "./priority-intelligence";
import { unifiedOrchestrationRouter } from "./unified-orchestration";
import { knowledgeGraphRouter } from "./knowledge-graph";
import { digitalOperatingLayerRouter } from "./digital-operating-layer";
import businessIntelligenceRouter from "./business-intelligence";

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);
router.use(contactRouter);
router.use(blueprintCategoriesRouter);
router.use(blueprintsRouter);
router.use(creatorPayoutsRouter);
router.use(toolCategoriesRouter);
router.use(toolsRouter);
router.use(affiliateLinksRouter);
router.use(usersRouter);
router.use(systemInstancesRouter);
router.use(buildSessionsRouter);
router.use(buildProgressRouter);
router.use(buildOutputsRouter);
router.use(userMemoryRouter);
router.use(userCredentialsRouter);
router.use(openrouterRouter);
router.use(adminRouter);
router.use(notificationsRouter);
router.use(userToolSelectionsRouter);
router.use(buildEngineRouter);
router.use(subscriptionsRouter);
router.use(creditsRouter);
router.use(adminAiRouter);
router.use(dashboardRouter);
router.use(aiOrchestratorRouter);
router.use(skillsRouter);
router.use(connectorsRouter);
router.use(runtimeRouter);
router.use(chatSessionsRouter);
router.use(browserAgentRouter);
router.use(browserIntelligenceRouter);
router.use(ashToolsRouter);
router.use(mediaBlobsRouter);
router.use(commandCenterRouter);
router.use(ashInsightsRouter);
router.use(empireRouter);
router.use(mediaGenRouter);
router.use(landingPagesRouter);
router.use(userAffiliateLinksRouter);
router.use(emailMarketingRouter);
router.use(domainsRouter);
router.use(publicPagesRouter);
router.use(scheduledTasksRouter);
router.use(revenueProvidersRouter);
router.use(publishingRouter);
router.use(webhooksRouter);
router.use(abTestsRouter);
router.use(referralsRouter);
router.use(clientsRouter);
router.use(whiteLabelRouter);
router.use(leaderboardRouter);
router.use(researchRouter);
router.use(developerRouter);
router.use(analyticsRouter);
router.use(socialRouter);
router.use(socialOAuthRouter);
// businessIntelligenceRouter must be mounted before businessesRouter: it
// serves the legacy GET /businesses/cross-business-summary path, which would otherwise be
// shadowed by businesses.ts's GET /businesses/:id (Express would match
// "cross-business-summary" as :id and never reach the BI handler).
router.use(businessIntelligenceRouter);
router.use(businessesRouter);
router.use(businessHealthRouter);
router.use(businessRecommendationsRouter);
router.use(approvalsRouter);
router.use(incomeMissionsRouter);
router.use(capabilitiesRouter);
router.use(customIntegrationsRouter);
router.use(venturesRouter);
router.use(launchRouter);
router.use(ashControlRouter);
router.use(monitoringRouter);
router.use(logsRouter);
router.use(executiveBrainRouter);
// Build 006: Executive Context Engine — context management, snapshots, diagnostics
router.use(executiveContextRouter);
// Build 007: Executive Judgment Engine — evaluate, compare, explain, risk, opportunity
router.use(executiveJudgmentRouter);
// Build 008: Executive Goal Engine — CRUD, hierarchy, priority, conflicts, progress, metrics
router.use(executiveGoalRouter);
// Build 009: Executive Planning Engine — generate, milestone, steps, history, dependencies, scoring
router.use(executivePlanRouter);
// Build 010: Executive Execution Engine — state machine, coordinator, steps, history, recovery, adapters
router.use("/executive-execution", executiveExecutionRouter);
// Build 011: Executive Observation Engine — ingest, chains, signals, trends, anomalies, correlations
router.use(["/executive-observation", "/api/executive-observation"], executiveObservationRouter);
// Build 012: Executive Reflection Engine — cases, timelines, reports, factors, scores, evidence
router.use(["/executive-reflection", "/api/executive-reflection"], executiveReflectionRouter);
// Build 013: Executive Principle Learning Engine — principles, patterns, graph, reports
router.use(["/executive-learning", "/api/executive-learning"], executiveLearningRouter);
// Build 014: Executive Governance & Adaptation Engine — policies, profiles, plans, rollback
router.use(["/executive-governance", "/api/executive-governance"], executiveGovernanceRouter);
// Build 015: Business Graph Engine — nodes, edges, KPIs, health, dependencies
router.use(["/business-graph", "/api/business-graph"], businessGraphRouter);
// Build 016: Business Analysis Engine — reports, findings, bottlenecks, constraints, leverage
router.use(["/business-analysis", "/api/business-analysis"], businessAnalysisRouter);
// Build 017: Opportunity Discovery Engine — ranked opportunities, evidence, scores
router.use(["/opportunity-discovery", "/api/opportunity-discovery"], opportunityDiscoveryRouter);
// Build 018: Future State Simulation Engine — scenarios, branches, outcomes, projections
router.use(["/future-simulation", "/api/future-simulation"], futureSimulationRouter);
// Build 019: Decision Intelligence Engine — evaluate, compare, select, justify
router.use(["/decision-intelligence", "/api/decision-intelligence"], decisionIntelligenceRouter);
// Build 020: Executive Strategy Engine — form strategy, pillars, objectives, dependencies, constraints
router.use(["/executive-strategy", "/api/executive-strategy"], executiveStrategyRouter);
// Build 021: Strategic Planning Engine — programmes, initiatives, milestones, sequences, readiness
router.use(["/strategic-planning", "/api/strategic-planning"], strategicPlanningRouter);
// Build 022: Capability Planning Engine — domains, requirements, gaps, readiness, dependencies
router.use(["/capability-planning", "/api/capability-planning"], capabilityPlanningRouter);
// Build 023: Operational Planning Engine — phases, work packages, dependencies, sequences, readiness
router.use(["/operational-planning", "/api/operational-planning"], operationalPlanningRouter);
// Build 024: Execution Orchestration Engine — assignments, owners, queues, policies, readiness
router.use(["/execution-orchestration", "/api/execution-orchestration"], executionOrchestrationRouter);
// Build 025: Authority Resolution Engine — requirements, grants, scopes, decisions, registry
router.use(authorityResolutionRouter);
// Build 026: Execution Risk Assessment Engine — risk profiles, mitigations, safety scores, registry
router.use(executionRiskRouter);
// Build 027: Execution Simulation Engine — scenarios, outcomes, state changes, rollback, registry
router.use(executionSimulationRouter);
// Build 028: Intelligent Workflow Execution Engine — nodes, edges, checkpoints, branches, rollback, registry
router.use(workflowExecutionRouter);
// Build 029: Universal Execution Engine — sessions, nodes, events, evidence, timeline, registry
router.use(universalExecutionRouter);
// Build 030: Universal Execution Adapter Framework — adapters, registry, capabilities, lifecycle, telemetry
router.use(adapterFrameworkRouter);
// Build 031: Adaptive Capability Intelligence Engine — health, reliability, availability, forecasts, optimizations
router.use("/capability-intelligence", capabilityIntelligenceRouter);
// Build 032: Platform Infrastructure Intelligence Engine — resources, health, capacity, forecasts, alerts
router.use("/platform-infrastructure", platformInfrastructureRouter);
router.use("/global-technology", globalTechnologyRouter);
router.use("/technology-relationships", technologyRelationshipsRouter);
router.use("/technology-evolution", technologyEvolutionRouter);
router.use("/systems-dynamics", systemsDynamicsRouter);
router.use("/tradeoffs", tradeoffIntelligenceRouter);
router.use("/portfolio", portfolioIntelligenceRouter);
router.use("/priority", priorityIntelligenceRouter);
// Build 040: Unified Cognitive Orchestration Engine — unified cycle, waves, diagnostics, registry
router.use("/orchestrator", unifiedOrchestrationRouter);
router.use("/graph", knowledgeGraphRouter);
router.use("/operating", digitalOperatingLayerRouter);
import { connectionsHubRouter } from "./connections-hub";
router.use("/connections", connectionsHubRouter);
import { certificationRouter } from "./certification";
router.use("/certification", certificationRouter);
import { launchHardeningRouter } from "./launch-hardening";
router.use("/launch-hardening", launchHardeningRouter);
// Build 046: Unified Platform Operating System — workspace, project, app, command, search, activity, registry
import { unifiedPlatformRouter } from "./unified-platform";
router.use("/platform", unifiedPlatformRouter);
// Build 047: Unified Workspace & Project System — businesses, projects, assets, health, activity, search
import { unifiedWorkspaceRouter } from "./unified-workspace";
router.use("/workspace", unifiedWorkspaceRouter);
import { unifiedAssetRouter } from "./unified-asset";
router.use("/assets", unifiedAssetRouter);
import { unifiedBuilderRuntimeRouter } from "./unified-builder-runtime";
router.use("/runtime", unifiedBuilderRuntimeRouter);
import { unifiedApplicationFrameworkRouter } from "./unified-application-framework";
router.use("/applications", unifiedApplicationFrameworkRouter);
import { unifiedVisualComponentFrameworkRouter } from "./unified-visual-component-framework";
router.use("/components", unifiedVisualComponentFrameworkRouter);
import { universalCanvasEngineRouter } from "./universal-canvas-engine";
router.use("/canvas", universalCanvasEngineRouter);
import { businessExperienceBuilderRouter } from "./business-experience-builder";
router.use("/experiences", businessExperienceBuilderRouter);
import ucieRouter from "./unified-customer-intelligence";
router.use("/customers", ucieRouter);
import ubpeRouter from "./unified-business-process";
router.use("/processes", ubpeRouter);
import commerceLifecycleRouter from "./commerce-lifecycle";
router.use(commerceLifecycleRouter);
import acquisitionLifecycleRouter from "./acquisition-lifecycle";
router.use(acquisitionLifecycleRouter);
import operationsLifecycleRouter from "./operations-lifecycle";
router.use(operationsLifecycleRouter);
import learningLifecycleRouter from "./learning-lifecycle";
router.use(learningLifecycleRouter);
import economyLifecycleRouter from "./economy-lifecycle";
router.use(economyLifecycleRouter);
import deviceLifecycleRouter from "./device-lifecycle";
router.use(deviceLifecycleRouter);
import deviceControlRouter from "./device-control";
router.use(deviceControlRouter);
import urcmpRouter from "./unified-revenue-commerce";
router.use("/commerce", urcmpRouter);
import ueciosRouter from "./unified-external-capability";
router.use("/capabilities", ueciosRouter);
import softwareFactoryRouter from "./software-factory";
router.use(softwareFactoryRouter);
import softwareEngineeringRouter from "./software-engineering";
router.use(softwareEngineeringRouter);
import builderBackendRouter from "./builder-backend";
router.use("/builder", builderBackendRouter);
import universalConnectionsRouter from "./universal-connections";
import businessImportRouter from "./business-import";
import apexRouter from "./apex";
import continuousIntelligenceRouter from "./continuous-intelligence";
import financialGrowthRouter from "./financial-growth";
import businessLifecycleRouter from "./business-lifecycle";
router.use(universalConnectionsRouter);
router.use(businessImportRouter);
router.use(apexRouter);
router.use(continuousIntelligenceRouter);
router.use(financialGrowthRouter);
router.use(businessLifecycleRouter);
router.use(omegaWorkforceRouter);
router.use(omegaCommunicationRouter);
router.use(sggExchangeRouter);
router.use(secureTransfersRouter);
router.use(visualizationContractsRouter);
import { computeViewportRouter } from "./compute-viewport";
import computeNexusRoutes from "./compute-nexus";
import { computeCreditsRouter } from "./compute-credits";
import adaptRouter from "./adapt";
import mcpRouter from "./mcp";
import computerBrowserRouter from "./computer-browser";
import universalIntelligenceRouter from "./universal-intelligence";
router.use("/compute", computeViewportRouter);
router.use("/compute", computeNexusRoutes);
router.use("/compute", computeCreditsRouter);
router.use(adaptRouter);
router.use(mcpRouter);
router.use(computerBrowserRouter);
router.use(universalIntelligenceRouter);

export default router;
