# Project Genesis Master Room Rebuild

## Status and reference

- Owner-approved direction: rebuild the orbital command-room environment only.
- Rollback point: `project-genesis-master-room-start-20261218` at `1d2a23d`.
- The described 1672×941 orbital-room reference image was not available for direct inspection during design. The implementation must follow the owner's written specification and must not claim a pixel match.
- The available 1672×941 image inspected in the workspace is a different SGG dashboard concept, not the orbital-room master.

## Goal

Replace the rejected room composition with a substantially more convincing, symmetric 16:9 orbital command room and large close-orbit Earth view. Keep the route isolated at `/dashboard?orbitalRoom=preview`; leave the ordinary dashboard as the default. Stop after room review and do not add ASH particles, HUD panels, faces, morphing, or voice controls.

## Approved visual direction

### Composition

- Camera sits behind two foreground consoles near eye height, aimed straight at a centered, low, broad, tiered platform and the expansive Earth horizon.
- A wide central window remains unobstructed. Heavy angled black/brushed-steel mullions frame it, with narrower side panes, visible edge depth, and engineered bulkheads.
- The horizon spans most of the central and side-window view, placed high enough to leave room for the platform and a visibly dominant lower-third floor medallion.
- The room is stationary. Earth rotation, cloud drift, and gentle orbital viewpoint motion use independent slow rates and stable elapsed-time updates.
- On mobile, use a deliberately composed crop and camera distance rather than shrinking the desktop framing. The room and Earth must remain visible and usable.

### Room materials and geometry

- Replace repeated generic primitives with a small set of deliberate architectural mesh families: angled window frames, layered wall/bulkhead panels, recessed seams, bevels, fasteners, and machined trim.
- Build a broad, low, centered platform from layered dark-metal tiers, restrained bronze/steel bevels, segmented machined surfaces, and a recessed cyan center.
- Place a close, concentric mechanical ceiling aperture above the platform. Use overlapping metal rings, recessed structure, and a restrained cyan optical center.
- Frame the lower left and right with decorative, visibly detailed consoles. Use dark housings, glass, physical switches and dials, bronze fittings, and small amber indicators; these are not interactive controls.
- Make the floor the dominant near field. The circular black/bronze medallion must show raised sculptural depth, an armored winged figure, halo, weapon, serpentine opponent, and an ornate circular border. Do not hide it behind the platform.
- Use physically plausible roughness/metalness, normal or height detail, contact shadows, and controlled reflections. Keep amber as warm architectural light and cyan limited to optical accents. Avoid underexposure, heavy bloom, and excessive neon.
- Preserve the existing reactor artwork unchanged.

### Earth and sky

- Use a correctly spherical, smoothly shaded Earth with recognizable satellite-derived land geography, deep-blue oceans, and a thin luminous blue atmospheric limb.
- Daylight and nighttime geography must blend through ordered shader masks. Warm city-light networks must align to geography and remain restricted to the night side.
- Use a distinct, independently moving cloud layer with realistic white cloud forms. Show two large simulated swirling storm systems toward the right. Add occasional localized, restrained lightning as a brief emissive change; do not claim live weather.
- Place a natural warm sunrise at the right horizon and sparse stars in the remaining dark sky.
- Do not use the reference screenshot as a background or as a substitute for 3D scene geometry.

## Asset strategy and provenance

Use a hybrid asset-led approach: original PlayCanvas room geometry and materials, plus freely usable, source-documented satellite-derived Earth assets where suitable.

Before shipping external image assets:

1. Verify each exact download URL, source organization, asset name/version, license or public-domain basis, and any required attribution.
2. Record provenance in a focused project document and include attribution where the license requires it.
3. Prefer NASA/NOAA or another source whose terms clearly permit the intended use. Do not infer that an image is public domain solely because it appears on a government or third-party site.
4. Do not use paid assets or services.

The medallion must use an original detailed sculptural asset or a verified suitably licensed asset. Simple procedural feather lines or a generic circular texture do not satisfy the requirement. If a suitable asset cannot be obtained or created within the environment, stop and report the exact blocker instead of claiming the approximation is photorealistic.

If an asset cannot be verified, do not silently substitute an unlicensed image or a stylized procedural approximation. Report which visual requirement remains blocked and what kind of source is needed.

## Implementation boundaries

- Limit application changes to the existing orbital-room scene, texture/material assets, and directly scoped room-only validation/evidence files.
- Preserve the current preview gate, standard dashboard route and layout, authentication, APIs, database, admin, public pages, shared styling, and OpenRouter/provider configuration.
- Preserve existing adaptive quality and PWA behavior, including the narrow Workbox exclusion for the oversized lazy room chunk. Do not raise general cache limits or disable the service worker.
- Retain reserved central ASH and side-HUD anchors, but leave them empty.
- Preserve reduced-motion support, hidden-tab pause, low-quality mode, graphics failure fallback, resource cleanup, resize handling, and the existing reactor artwork.
- Add no dependencies unless a clearly scoped, necessary implementation requirement is identified and approved separately.
- Do not publish or deploy.

## Performance and responsive behavior

- Profile the current scene and identify CPU, draw-call, texture upload, and GPU bottlenecks before adding higher-resolution assets or geometry.
- Keep adaptive high/balanced/low tiers with stable transitions; tune asset resolution, shadow work, post effects, and render scale according to measured limits.
- Avoid per-frame asset or geometry regeneration. Do not render continuously while the page is hidden.
- Preserve visual legibility on mobile and low-quality devices. If full 3D is unavailable, show the existing accessible fallback and a working route back to the standard dashboard.

## Validation and acceptance

### Visual evidence

- Capture an actual 1440×900 desktop render and 390×844 mobile render from the room route.
- Capture desktop at separated times to demonstrate Earth rotation, independent cloud motion, orbital camera motion, and a stable room.
- Verify visible continents, day/night terminator, city lights on the night side, clouds, simulated storms, atmospheric limb, stars, and right-horizon sunlight.
- Verify the medallion relief, podium, ceiling rings, window framing, foreground consoles, exposure, and mobile composition.
- Label local synthetic harness captures as such. Use authenticated E2E only through an existing secure testing method; do not create production users or bypass authentication.
- Do not claim pixel comparison unless the actual master image is available to the test process.

### Functional and build checks

- Verify preview access control, default dashboard behavior, return to the legacy dashboard, repeated route entry/exit, no simultaneous legacy/new renderer loops, and cleanup.
- Verify reduced motion, hidden-tab pause, resize, WebGL context loss/recovery, low-quality and no-WebGL fallback, and offline fallback.
- Run the web typecheck and complete production build. Confirm the preview chunk remains normally loadable online and that unrelated assets retain existing Workbox behavior.
- Measure frame time, FPS, draw calls, renderer, and available hardware details by quality tier. Identify SwiftShader/software rendering honestly and do not describe it as physical-GPU performance.

## Review gate

The work ends with a room-only visual and functional review, a changed-path list, test/build outcomes, retained screenshot evidence, asset provenance, hardware limitations, and a comparison against the written reference specification. Do not advance to ASH construction until the owner reviews the room.
