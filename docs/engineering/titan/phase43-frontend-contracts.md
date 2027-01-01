# Project TITAN Phase 43 — Frontend/Backend Contract Mapping

This document is generated from the backend route tree and is a Replit integration contract, not a visual redesign. It preserves the existing public website, dashboard, ASH Executive Brain, and all backend behavior.

## Contract precision

Every resolved backend operation is mapped exactly once. Field/envelope details are explicit static inference where the code does not expose a shared machine-readable schema; server-side validation remains authoritative.

## Regeneration and verification commands

Run these commands in order whenever backend routes or contract metadata change:

```bash
python scripts/audit/phase43_contract_map.py
cd lib/api-spec && ./node_modules/.bin/orval --config ./orval.config.ts
cd ../.. && python scripts/audit/phase43_resolve_zod_export_collisions.py
python scripts/audit/verify_phase43_contracts.py
```

The OpenAPI/generated-client step is additive for existing precise handwritten operations. The export-collision resolver is required after Orval because Orval emits same-named zod schemas and TypeScript parameter/body types.

## Required future page architecture

| Future page | Capabilities | Integration rule |
| --- | ---: | --- |
| Main Dashboard | 7 | Use generated React Query clients, server-backed state, explicit loading/empty/error states, business context where required, progress polling/events for durable work, and approval UI for sensitive mutations. |
| Empire | 7 | Use generated React Query clients, server-backed state, explicit loading/empty/error states, business context where required, progress polling/events for durable work, and approval UI for sensitive mutations. |
| Individual Business Workspace | 12 | Use generated React Query clients, server-backed state, explicit loading/empty/error states, business context where required, progress polling/events for durable work, and approval UI for sensitive mutations. |
| Builder | 14 | Use generated React Query clients, server-backed state, explicit loading/empty/error states, business context where required, progress polling/events for durable work, and approval UI for sensitive mutations. |
| Universal Connections Hub | 7 | Use generated React Query clients, server-backed state, explicit loading/empty/error states, business context where required, progress polling/events for durable work, and approval UI for sensitive mutations. |
| ASH Device Control Center | 8 | Use generated React Query clients, server-backed state, explicit loading/empty/error states, business context where required, progress polling/events for durable work, and approval UI for sensitive mutations. |
| ASH Browser Intelligence | 2 | Use generated React Query clients, server-backed state, explicit loading/empty/error states, business context where required, progress polling/events for durable work, and approval UI for sensitive mutations. |
| Business Operations | 20 | Use generated React Query clients, server-backed state, explicit loading/empty/error states, business context where required, progress polling/events for durable work, and approval UI for sensitive mutations. |
| Financial Missions | 11 | Use generated React Query clients, server-backed state, explicit loading/empty/error states, business context where required, progress polling/events for durable work, and approval UI for sensitive mutations. |
| ASH Intelligence | 42 | Use generated React Query clients, server-backed state, explicit loading/empty/error states, business context where required, progress polling/events for durable work, and approval UI for sensitive mutations. |
| SGG Exchange | 6 | Use generated React Query clients, server-backed state, explicit loading/empty/error states, business context where required, progress polling/events for durable work, and approval UI for sensitive mutations. |
| Owner Administration | 16 | Use generated React Query clients, server-backed state, explicit loading/empty/error states, business context where required, progress polling/events for durable work, and approval UI for sensitive mutations. |

## Capability index

| Capability | Page | Operations | ASH pathway |
| --- | --- | ---: | --- |
| `ab_tests` | Business Operations | 8 | `mission_control` (ash_intelligence_pathway) |
| `acquisition_lifecycle` | Business Operations | 15 | `customer_acquisition` (governed_ash_tool) |
| `adapt` | Main Dashboard | 48 | `mission_control` (ash_intelligence_pathway) |
| `adapter_framework` | ASH Intelligence | 9 | `mission_control` (ash_intelligence_pathway) |
| `admin_ai` | Owner Administration | 10 | `mission_control` (owner_controlled_ash_pathway) |
| `admin` | Owner Administration | 33 | `mission_control` (owner_controlled_ash_pathway) |
| `affiliate_links` | Financial Missions | 5 | `mission_control` (ash_intelligence_pathway) |
| `ai_orchestrator` | ASH Intelligence | 9 | `mission_control` (ash_intelligence_pathway) |
| `analytics` | Business Operations | 13 | `mission_control` (ash_intelligence_pathway) |
| `apex` | ASH Intelligence | 8 | `apex_intelligence` (governed_ash_tool) |
| `approvals` | Owner Administration | 4 | `mission_control` (ash_intelligence_pathway) |
| `ash_control` | ASH Intelligence | 11 | `mission_control` (ash_intelligence_pathway) |
| `ash_insights` | ASH Intelligence | 2 | `mission_control` (ash_intelligence_pathway) |
| `ash_tools` | ASH Intelligence | 12 | `mission_control` (ash_intelligence_pathway) |
| `auth` | Public website/account shell | 12 | `mission_control` (owner_controlled_ash_pathway) |
| `authority_resolution` | ASH Intelligence | 10 | `mission_control` (owner_controlled_ash_pathway) |
| `blueprint_categories` | SGG Exchange | 5 | `mission_control` (ash_intelligence_pathway) |
| `blueprints` | SGG Exchange | 19 | `mission_control` (ash_intelligence_pathway) |
| `browser_agent` | ASH Browser Intelligence | 2 | `browser_intelligence` (governed_ash_tool) |
| `browser_intelligence` | ASH Browser Intelligence | 2 | `browser_intelligence` (governed_ash_tool) |
| `build_engine` | Builder | 6 | `software_engineering` (governed_ash_tool) |
| `build_outputs` | Builder | 2 | `mission_control` (ash_intelligence_pathway) |
| `build_progress` | Builder | 3 | `mission_control` (ash_intelligence_pathway) |
| `build_sessions` | Builder | 4 | `mission_control` (ash_intelligence_pathway) |
| `builder_backend` | Builder | 50 | `software_engineering` (governed_ash_tool) |
| `business_analysis` | Empire | 12 | `get_business_context` (governed_ash_tool) |
| `business_experience_builder` | Builder | 13 | `business_maintenance` (governed_ash_tool) |
| `business_graph` | Empire | 24 | `get_business_context` (governed_ash_tool) |
| `business_health` | Individual Business Workspace | 2 | `get_business_context` (governed_ash_tool) |
| `business_import` | Individual Business Workspace | 13 | `business_import` (governed_ash_tool) |
| `business_intelligence` | Individual Business Workspace | 12 | `get_business_context` (governed_ash_tool) |
| `business_lifecycle` | Individual Business Workspace | 7 | `business_lifecycle` (governed_ash_tool) |
| `business_recommendations` | Individual Business Workspace | 4 | `review_strategy` (governed_ash_tool) |
| `businesses` | Individual Business Workspace | 9 | `business_maintenance` (governed_ash_tool) |
| `capabilities` | ASH Intelligence | 7 | `mission_control` (ash_intelligence_pathway) |
| `capability_intelligence` | ASH Intelligence | 8 | `mission_control` (ash_intelligence_pathway) |
| `capability_planning` | ASH Intelligence | 10 | `mission_control` (ash_intelligence_pathway) |
| `certification` | Owner Administration | 11 | `mission_control` (ash_intelligence_pathway) |
| `chat_sessions` | ASH Intelligence | 5 | `mission_control` (ash_intelligence_pathway) |
| `clients` | Business Operations | 8 | `mission_control` (ash_intelligence_pathway) |
| `command_center` | Main Dashboard | 2 | `mission_control` (ash_intelligence_pathway) |
| `commerce_lifecycle` | Business Operations | 15 | `commerce_operations` (governed_ash_tool) |
| `compute_credits` | Financial Missions | 16 | `compute` (governed_ash_tool) |
| `compute_viewport` | ASH Device Control Center | 10 | `compute` (governed_ash_tool) |
| `computer_browser` | ASH Device Control Center | 10 | `browser_intelligence` (governed_ash_tool) |
| `connections_hub` | Universal Connections Hub | 10 | `assist_connection` (governed_ash_tool) |
| `connectors` | Universal Connections Hub | 3 | `connector_action` (governed_ash_tool) |
| `contact` | Public website/account shell | 1 | `mission_control` (ash_intelligence_pathway) |
| `continuous_intelligence` | ASH Intelligence | 9 | `continuous_intelligence` (governed_ash_tool) |
| `creator_payouts` | Financial Missions | 4 | `mission_control` (ash_intelligence_pathway) |
| `credits` | Financial Missions | 6 | `mission_control` (ash_intelligence_pathway) |
| `custom_integrations` | Universal Connections Hub | 9 | `define_integration` (governed_ash_tool) |
| `dashboard` | Main Dashboard | 7 | `mission_control` (ash_intelligence_pathway) |
| `decision_intelligence` | ASH Intelligence | 9 | `mission_control` (ash_intelligence_pathway) |
| `developer` | Owner Administration | 6 | `mission_control` (ash_intelligence_pathway) |
| `device_control` | ASH Device Control Center | 30 | `device_control` (governed_ash_tool) |
| `device_lifecycle` | ASH Device Control Center | 12 | `device_control` (governed_ash_tool) |
| `digital_operating_layer` | Business Operations | 10 | `mission_control` (ash_intelligence_pathway) |
| `domains` | Business Operations | 8 | `mission_control` (ash_intelligence_pathway) |
| `economy_lifecycle` | Financial Missions | 16 | `business_economy` (governed_ash_tool) |
| `email_marketing` | Business Operations | 29 | `customer_acquisition` (governed_ash_tool) |
| `empire` | Empire | 17 | `get_empire_overview` (governed_ash_tool) |
| `execution_orchestration` | ASH Intelligence | 10 | `mission_control` (ash_intelligence_pathway) |
| `execution_risk` | ASH Intelligence | 8 | `mission_control` (ash_intelligence_pathway) |
| `execution_simulation` | ASH Intelligence | 8 | `mission_control` (ash_intelligence_pathway) |
| `executive_brain` | ASH Intelligence | 44 | `mission_control` (ash_intelligence_pathway) |
| `executive_context` | ASH Intelligence | 20 | `mission_control` (ash_intelligence_pathway) |
| `executive_execution` | ASH Intelligence | 24 | `mission_control` (ash_intelligence_pathway) |
| `executive_goal` | ASH Intelligence | 20 | `mission_control` (ash_intelligence_pathway) |
| `executive_governance` | ASH Intelligence | 22 | `mission_control` (ash_intelligence_pathway) |
| `executive_judgment` | ASH Intelligence | 8 | `mission_control` (ash_intelligence_pathway) |
| `executive_learning` | ASH Intelligence | 18 | `learning_operations` (governed_ash_tool) |
| `executive_observation` | ASH Intelligence | 15 | `mission_control` (ash_intelligence_pathway) |
| `executive_plan` | ASH Intelligence | 22 | `mission_control` (ash_intelligence_pathway) |
| `executive_reflection` | ASH Intelligence | 16 | `mission_control` (ash_intelligence_pathway) |
| `executive_strategy` | ASH Intelligence | 9 | `mission_control` (ash_intelligence_pathway) |
| `financial_growth` | Financial Missions | 9 | `financial_growth` (governed_ash_tool) |
| `future_simulation` | Empire | 11 | `mission_control` (ash_intelligence_pathway) |
| `global_technology` | ASH Intelligence | 9 | `mission_control` (ash_intelligence_pathway) |
| `health` | Public website/account shell | 3 | `mission_control` (ash_intelligence_pathway) |
| `income_missions` | Financial Missions | 8 | `financial_growth` (governed_ash_tool) |
| `knowledge_graph` | ASH Intelligence | 10 | `mission_control` (ash_intelligence_pathway) |
| `landing_pages` | Business Operations | 11 | `mission_control` (ash_intelligence_pathway) |
| `launch_hardening` | Owner Administration | 9 | `mission_control` (ash_intelligence_pathway) |
| `launch` | Owner Administration | 1 | `mission_control` (ash_intelligence_pathway) |
| `leaderboard` | Business Operations | 7 | `mission_control` (ash_intelligence_pathway) |
| `learning_lifecycle` | ASH Intelligence | 11 | `learning_operations` (governed_ash_tool) |
| `logs` | Owner Administration | 4 | `mission_control` (ash_intelligence_pathway) |
| `mcp` | Main Dashboard | 12 | `mission_control` (ash_intelligence_pathway) |
| `media_blobs` | Business Operations | 1 | `mission_control` (ash_intelligence_pathway) |
| `media_gen` | Business Operations | 6 | `mission_control` (ash_intelligence_pathway) |
| `monitoring` | Individual Business Workspace | 4 | `get_business_context` (governed_ash_tool) |
| `notifications` | Main Dashboard | 3 | `mission_control` (ash_intelligence_pathway) |
| `omega_communication` | Owner Administration | 44 | `omega_workforce` (governed_ash_tool) |
| `omega_workforce` | Owner Administration | 12 | `omega_workforce` (governed_ash_tool) |
| `openrouter` | Owner Administration | 4 | `mission_control` (ash_intelligence_pathway) |
| `operational_planning` | ASH Intelligence | 10 | `mission_control` (ash_intelligence_pathway) |
| `operations_lifecycle` | Business Operations | 20 | `business_operations` (governed_ash_tool) |
| `opportunity_discovery` | Empire | 10 | `mission_control` (ash_intelligence_pathway) |
| `platform_infrastructure` | Owner Administration | 9 | `mission_control` (ash_intelligence_pathway) |
| `portfolio_intelligence` | Empire | 10 | `mission_control` (ash_intelligence_pathway) |
| `priority_intelligence` | Empire | 10 | `mission_control` (ash_intelligence_pathway) |
| `public_pages` | Public website/account shell | 5 | `mission_control` (ash_intelligence_pathway) |
| `publishing` | Business Operations | 5 | `mission_control` (ash_intelligence_pathway) |
| `referrals` | Business Operations | 4 | `mission_control` (ash_intelligence_pathway) |
| `research` | ASH Intelligence | 2 | `research` (governed_ash_tool) |
| `revenue_providers` | Financial Missions | 6 | `business_economy` (governed_ash_tool) |
| `runtime` | Builder | 15 | `software_engineering` (governed_ash_tool) |
| `scheduled_tasks` | Business Operations | 5 | `mission_control` (ash_intelligence_pathway) |
| `secure_transfers` | SGG Exchange | 19 | `secure_transfer` (governed_ash_tool) |
| `sgg_exchange` | SGG Exchange | 40 | `sgg_exchange` (governed_ash_tool) |
| `skills` | ASH Intelligence | 4 | `mission_control` (ash_intelligence_pathway) |
| `social_oauth` | Business Operations | 2 | `schedule_post` (governed_ash_tool) |
| `social` | Business Operations | 7 | `schedule_post` (governed_ash_tool) |
| `software_engineering` | Builder | 5 | `software_engineering` (governed_ash_tool) |
| `software_factory` | Builder | 10 | `software_factory` (governed_ash_tool) |
| `strategic_planning` | ASH Intelligence | 10 | `mission_control` (ash_intelligence_pathway) |
| `subscriptions` | Financial Missions | 5 | `mission_control` (ash_intelligence_pathway) |
| `system_instances` | Individual Business Workspace | 11 | `mission_control` (ash_intelligence_pathway) |
| `systems_dynamics` | ASH Intelligence | 10 | `mission_control` (ash_intelligence_pathway) |
| `technology_evolution` | ASH Intelligence | 10 | `mission_control` (ash_intelligence_pathway) |
| `technology_relationships` | ASH Intelligence | 12 | `mission_control` (ash_intelligence_pathway) |
| `tool_categories` | SGG Exchange | 4 | `mission_control` (ash_intelligence_pathway) |
| `tools` | SGG Exchange | 5 | `mission_control` (ash_intelligence_pathway) |
| `tradeoff_intelligence` | ASH Intelligence | 9 | `mission_control` (ash_intelligence_pathway) |
| `unified_application_framework` | Builder | 14 | `mission_control` (ash_intelligence_pathway) |
| `unified_asset` | Individual Business Workspace | 14 | `mission_control` (ash_intelligence_pathway) |
| `unified_builder_runtime` | Builder | 17 | `software_engineering` (governed_ash_tool) |
| `unified_business_process` | Individual Business Workspace | 13 | `business_maintenance` (governed_ash_tool) |
| `unified_customer_intelligence` | Business Operations | 13 | `business_operations` (governed_ash_tool) |
| `unified_external_capability` | Universal Connections Hub | 19 | `run_integration_action` (governed_ash_tool) |
| `unified_orchestration` | ASH Intelligence | 10 | `mission_control` (ash_intelligence_pathway) |
| `unified_platform` | Builder | 14 | `mission_control` (ash_intelligence_pathway) |
| `unified_revenue_commerce` | Financial Missions | 19 | `commerce_operations` (governed_ash_tool) |
| `unified_visual_component_framework` | Builder | 14 | `mission_control` (ash_intelligence_pathway) |
| `unified_workspace` | Individual Business Workspace | 26 | `mission_control` (ash_intelligence_pathway) |
| `universal_canvas_engine` | Builder | 13 | `mission_control` (ash_intelligence_pathway) |
| `universal_connections` | Universal Connections Hub | 33 | `assist_connection` (governed_ash_tool) |
| `universal_execution` | ASH Intelligence | 9 | `mission_control` (ash_intelligence_pathway) |
| `universal_intelligence` | ASH Intelligence | 4 | `mission_control` (ash_intelligence_pathway) |
| `user_affiliate_links` | Financial Missions | 7 | `mission_control` (ash_intelligence_pathway) |
| `user_credentials` | Universal Connections Hub | 6 | `list_integrations` (governed_ash_tool) |
| `user_memory` | ASH Intelligence | 4 | `recall_memory` (governed_ash_tool) |
| `user_tool_selections` | Universal Connections Hub | 3 | `list_capabilities` (governed_ash_tool) |
| `users` | Owner Administration | 5 | `mission_control` (ash_intelligence_pathway) |
| `ventures` | Individual Business Workspace | 4 | `get_venture` (governed_ash_tool) |
| `visualization_contracts` | Main Dashboard | 3 | `mission_control` (ash_intelligence_pathway) |
| `webhooks` | Owner Administration | 9 | `mission_control` (ash_intelligence_pathway) |
| `white_label` | Owner Administration | 6 | `mission_control` (ash_intelligence_pathway) |
| `workflow_execution` | Business Operations | 9 | `business_operations` (governed_ash_tool) |
| `compute_nexus_frontend` | Main Dashboard | 2 | `compute` (governed_ash_tool) |
| `compute_nexus_optimization` | ASH Device Control Center | 4 | `compute` (governed_ash_tool) |
| `compute_nexus_owner` | Owner Administration | 14 | `compute` (governed_ash_tool) |
| `compute_nexus_recovery` | ASH Device Control Center | 5 | `compute` (governed_ash_tool) |
| `compute_nexus_security` | ASH Device Control Center | 6 | `compute` (governed_ash_tool) |
| `compute_nexus_sessions` | ASH Device Control Center | 4 | `compute` (governed_ash_tool) |

## Frontend implementation rules for Replit

1. Do not invent controls that lack mapped backend operations; every supported control must resolve to an endpoint in `phase43-capability-map.json`.
2. Do not bypass owner approval, device permission, browser permission, financial, credential, legal, publishing or transfer boundaries.
3. Use server state as authoritative; no fabricated progress, revenue, health, approval or execution state.
4. ASH interaction must use the existing ASH/Executive Brain and governed lifecycle tools, not a separate intelligence.
5. Durable jobs, missions, builds, workflows, browser/device sessions and transfers need explicit execution status plus cancellation or rollback UI where the contract marks support.
6. Empty and error states are required even when the backend has no records yet.
7. SGG Exchange transfer-preparation UI must collect controlled legal/provider evidence and display the backend ownership-domain matrix exactly as evidence, not as completed external transfer verification.
8. SGG Exchange marketplace completion UI must require the linked secure-transfer lifecycle; do not present direct finalization as a bypass.
9. Controlled creative-marketing UI must display verified Builder/Studio/landing/audience/conversion/performance evidence exactly as backend evidence and keep social/email/landing activation as draft-only controls.
10. Media Studio must not present Builder-generated SVG registration as raster image, video or audio generation; unsupported modalities must remain explicitly unavailable.
11. Owner Administration certification UI must display the machine-readable backend certification exactly as controlled-scope evidence, including external live dependency classifications and non-production boundaries.
12. The actual visual redesign remains Replit scope and is not performed by this backend phase.
