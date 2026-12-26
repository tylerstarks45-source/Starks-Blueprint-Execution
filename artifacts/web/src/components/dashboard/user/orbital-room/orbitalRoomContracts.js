/**
 * Modular integration boundaries for Project Genesis (Phase 3+ future stages).
 *
 * Current stage (Room Only) does NOT instantiate ASH particles, morphing shapes,
 * facial animation, workforce overlays, or live backend calls. These exported
 * contracts reserve exact 3D anchor transforms and scoped API boundaries so
 * future stages can attach without refactoring the orbital room or altering
 * backend contracts.
 */

export const ORBITAL_ROOM_ANCHORS = Object.freeze({
  /** Center of the tiered round black-chrome podium, reserved for future ASH core. */
  podiumBase: Object.freeze([0, 0, -2.4]),
  /** Floating anchor above the podium for future instanced black chrome cubes/spheres, shape providers, charts, and rigged speaking face. */
  ashCenterAnchor: Object.freeze([0, 1.92, -2.4]),
  /** Reserved spatial volume for future left portfolio hologram (unpopulated in Room Only stage). */
  leftPortfolioZone: Object.freeze([-4.6, 2.25, -2.1]),
  /** Reserved spatial volume for future right workforce hologram (unpopulated in Room Only stage). */
  rightWorkforceZone: Object.freeze([4.6, 2.25, -2.1]),
  /** Reserved upper band for future authenticated status telemetry (unpopulated in Room Only stage). */
  topStatusZone: Object.freeze([0, 4.4, -2.4]),
  /** Reserved lower foreground band for future ASH voice interaction controls (unpopulated in Room Only stage). */
  bottomVoiceZone: Object.freeze([0, 0.95, 1.2]),
});

/**
 * Existing authenticated SGG backend contracts preserved verbatim for future
 * phases. No second agent or direct model provider is permitted (OpenRouter only).
 * Account-wide ASH control remains subject to user ownership, business scope,
 * and existing ASH Control / Approvals policies.
 */
export const PRESERVED_BACKEND_CONTRACTS = Object.freeze({
  dashboard: Object.freeze({
    systems: '/api/system-instances',
    businesses: '/api/businesses',
    credits: '/api/credits/me',
  }),
  ash: Object.freeze({
    agentJson: '/api/ai-orchestrator/agent',
    agentStreamSse: '/api/ai-orchestrator/agent/stream',
    liveVoiceWs: '/api/ash-live',
    controlPolicy: '/api/ash-control',
    approvals: '/api/approvals',
  }),
  modelRoutingPolicy: 'openrouter-only',
});

/**
 * Creates a passive, zero-side-effect integration boundary object that future
 * ASH particle/viseme/data controllers can register against.
 */
export function createOrbitalRoomBoundary() {
  let centerAnchorEntity = null;
  let cameraResetHandler = null;

  return {
    anchors: ORBITAL_ROOM_ANCHORS,
    contracts: PRESERVED_BACKEND_CONTRACTS,
    setCenterAnchorEntity(entity) {
      centerAnchorEntity = entity;
    },
    getCenterAnchorEntity() {
      return centerAnchorEntity;
    },
    setCameraResetHandler(handler) {
      cameraResetHandler = handler;
    },
    resetCamera() {
      if (typeof cameraResetHandler === 'function') {
        cameraResetHandler();
      }
    },
  };
}
