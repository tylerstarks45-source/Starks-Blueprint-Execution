# Project Helix 9000 Dashboard Design

## Status

The user approved the recommended design direction. This written specification
is awaiting user review; implementation has not started.

## Goal

Transform the existing user dashboard into a real-time 3D Project Helix 9000
laboratory inspired by the supplied reference image and engineering directive.
The room, central ASH core, double helix, platform, ceiling, floor, and physical
displays must be actual 3D scene elements—not a static image or video with
ordinary dashboard cards layered over it.

The dashboard remains part of the existing Starks Global Group web product.
It must continue to expose working platform functions, show only verified data,
and use the existing ASH and authenticated backend rather than introducing a
second AI agent.

## Scope

### In scope

- Replace the user-facing command-center presentation on `/dashboard` with a
  modular WebGL laboratory while preserving the current application route,
  authentication, onboarding, and user-dashboard navigation.
- Keep the admin dashboard on its current route and layout.
- Create a true 3D circular laboratory with a central ASH platform and a
  rotating, double-stranded DNA visualization.
- Integrate physical displays with existing business, system, analytics, and
  ASH functions where verified APIs and routes already exist.
- Provide accessible, readable controls and a useful non-WebGL fallback.
- Remove fabricated dashboard metrics, health states, map activity, and sample
  system tasks; show real values, explicit empty states, or unavailable states.
- Keep a future character-renderer boundary for an Unreal Engine connection
  without representing that connection as implemented.

### Out of scope

- A separate game artifact, a new dashboard route, or a replacement ASH agent.
- Unreal Engine integration, a new conversational model, or a new AI provider.
- Microphone input, live voice synchronization, or ASH activity states unless
  the existing backend provides the required event/audio integration and it is
  verified.
- Financial actions, approvals, or task controls that are not already supported
  by authenticated platform endpoints.
- Displaying private model reasoning or claiming that an animation represents
  real AI work when no matching platform event exists.

## Current project context

`DashboardPage.jsx` supplies the dashboard context, authentication layout, and
onboarding. `DashboardRouter.jsx` keeps admin users on `AdminDashboardLayout`;
other users reach `UserDashboardLayout`, which currently renders
`CommandCenterDashboard`.

The current command center already has a useful integration starting point:
it loads system instances from
`GET /api/system-instances?limit=20&sort=updatedAt&order=desc`, and the ASH
assistant sends chat messages to `POST /api/ash/chat`. `ASHReactor.jsx` is a
2D canvas animation with clickable nodes, not a 3D environment. It also uses
sample nodes when there are no real systems. The command center contains
randomized performance data, fixed health labels, a made-up country count, and
example tasks. The ASH panel has text chat and browser speech synthesis, but
the inspected UI does not provide microphone input or synchronized streaming
voice states.

The web app uses React 19.1.0 and Vite. No Three.js/React Three Fiber dependency
or 3D model, HDR environment, or material texture was found in the inspected web
assets. The existing `cc-background.jpg`, `reactor-platform.jpg`, and
`ash-face.jpg` may remain useful visual references/assets, but none substitutes
for the required 3D room.

## Approaches considered

1. **Real 3D room with accessible interfaces anchored to physical displays
   (selected).** Build the room and display hardware in Three.js through
   React Three Fiber. Render dashboard controls as accessible React interfaces
   attached to the corresponding 3D display surfaces. This gives a true 3D
   scene while keeping text, charts, forms, and keyboard navigation usable.
2. **Render all interface content as 3D textures.** This is more immersive, but
   creates avoidable text-quality, responsive-layout, and accessibility
   problems, and makes existing product flows harder to reuse.
3. **Use a static scene image with HTML panels.** This is quicker, but does not
   satisfy the directive's requirement for a genuine 3D environment.

## Architecture

### Dashboard boundary

Keep the existing dashboard entry point and role routing. Replace the
user-facing command-center composition, not the authentication or admin
architecture. Existing feature routes and dialogs remain the source of truth
for detailed workflows. A scene display may focus and summarize a function;
opening a detail view must route to or reuse the existing product interface
rather than creating a duplicate implementation.

Use React Three Fiber and Three.js for the scene, subject to confirming
React-19-compatible package versions during implementation. Keep the scene
independent from business API calls: a dashboard data layer supplies typed,
already-authorized view data to the scene and interface components. The scene
may select a display or request a camera focus; it must not issue privileged
business operations itself.

### Component responsibilities

- **Laboratory scene:** Owns the renderer, scene composition, lighting, camera,
  background, and quality settings.
- **Room shell:** Builds the circular room, ceiling rings, glass and metallic
  surfaces, columns, floor, and fixed furniture.
- **ASH core and helix:** Renders the central platform and animated 3D
  double helix. It receives explicit visual state and never invents activity.
- **Physical displays:** Positions dashboard modules on physical screen
  meshes. Their readable controls use React DOM interfaces, with clear focus
  and selection states.
- **Camera controller:** Supports the reference default view, focus transitions,
  limited orbit/zoom, reset-to-main-view, and an optional bounded exploration
  mode.
- **Dashboard data layer:** Loads real user-scoped data, tracks loading/error/
  empty states, and maps only verified API responses into display models.
- **Accessible navigation and fallback:** Provides keyboard- and
  screen-reader-operable routes and a simplified non-WebGL dashboard.
- **Graphics settings:** Selects quality, motion, and detail settings based on
  user choice, device capability, and reduced-motion preference.

Keep these responsibilities in focused modules. Do not put scene geometry,
API loading, and product actions into one dashboard component.

## Visual and interaction design

Use the supplied reference for composition: a central cylindrical glass core
containing a luminous DNA helix, a broad circular platform, layered ceiling
rings, a reflective floor, and physical displays around the room. The
reference is a composition and visual target, not a promise of pixel-identical
photorealism. Do not use the screenshot itself as the environment background.
New model or texture assets must have an identified source and suitable usage
rights.

Follow the directive's restrained palette: obsidian `#05070A`, carbon
`#101419`, gunmetal `#252B32`, titanium `#414950`, silver `#A6B0BA`, ice blue
`#A8DCFF`, and white `#E8F1F8`. Use emerald only for verified positive states,
amber for warnings, and red for critical conditions. Avoid broad rainbow
glows, rapid flashing, and decorative motion that competes with readable data.

The default camera presents the room and central core at dashboard entry.
Users can select a physical display to focus it, return to the default view,
and use visible controls to zoom. Optional WASD/touch exploration is bounded
by simple collision limits, but roaming is never required to reach navigation,
ASH chat, or critical controls. On smaller screens, use a simplified fixed
camera and direct touch selection rather than requiring room exploration.

Top-level navigation, status, and a bottom command console may be visually
integrated with the laboratory, but remain accessible HTML controls rather
than text baked into textures. Screen-reader users and keyboard-only users
must have a parallel, clearly labeled path to the same features.

## Data and ASH behavior

The data layer uses the existing authenticated client conventions and
current-user APIs. Before wiring a display, verify its endpoint, response
meaning, tenant/user scope, and freshness. Do not infer a metric from unrelated
data or reuse a hard-coded number to fill a gap.

Replace the current randomized performance chart and map dots, fixed
“Optimal/Secure/Active/99.99%” labels, hard-coded country count, and sample
tasks with verified backend data. If a source does not exist or returns no
records, show an explicit “not connected,” “unavailable,” or empty state and
provide a supported next action where one exists. Avoid simulated live
activity, misleading uptime, and fabricated financial totals.

Continue to use the existing ASH chat path. The central core may show an
idle/listening/thinking/speaking/building/executing/completed/warning/critical
state only when a real backend event or verified client audio state supplies
that state. Text-only chat can show a corresponding conversation state, but
must not imply microphone input or live speech when neither exists. Use no
model-generated arbitrary frontend code or hidden reasoning as a control
channel. A future avatar renderer can be attached through a documented adapter
boundary; no Unreal connection is claimed by this design.

Any action that changes business or system state must continue through its
existing authenticated route and permission/approval flow. The scene must not
expose controls that bypass user ownership checks, authorization, audit
logging, or existing approval requirements.

## Reliability, performance, and accessibility

- Detect WebGL failure and render a simplified, functional dashboard with the
  same supported navigation and data access; do not leave a blank page.
- Support reduced motion, pause nonessential animation while the page is
  hidden, and provide a low-detail mode.
- Offer quality presets corresponding to the directive's Ultra, High,
  Balanced, Performance, and Lightweight levels. Reduce shadow, particle,
  geometry, and rendering costs at lower levels; do not change data accuracy.
- Lazy-load large scene assets and keep repeated geometry efficient. Provide a
  loading state and recover from WebGL context loss when the browser permits.
- Keep all critical actions available without camera movement. Use visible
  focus indicators, semantic labels, adequate contrast, and touch targets.
- Treat 60 FPS on a capable desktop as a target to measure, not a claim. Record
  measured performance on the implementation's agreed test devices and tune
  quality presets against those results.

## Verification and acceptance criteria

The feature is acceptable when:

1. `/dashboard` displays a real Three.js/WebGL laboratory with visible room
   depth, a central platform, and a true 3D double helix; it is not a static
   screenshot or a 2D canvas presented as 3D.
2. The default view follows the reference composition, and display focus,
   zoom/reset, navigation, and the supported optional exploration controls
   work without blocking the existing dashboard features.
3. ASH chat and existing dashboard workflows continue to use their current
   backend and permission paths; no second agent or unsupported action is
   introduced.
4. Every metric and status shown comes from a verified source. Empty, missing,
   stale, and failed data sources are represented honestly, with no sample
   systems/tasks or random metric values in production views.
5. Keyboard-only and screen-reader users can reach the same core routes and
   controls. Reduced-motion, small-screen, low-detail, WebGL-failure, and
   loading/error states remain usable.
6. The admin dashboard is unchanged, and existing auth, onboarding, user
   ownership, and feature routing continue to behave as before.
7. Verification includes component/data mapping tests, interaction and route
   checks, an empty-data case, API failure states, a no-WebGL fallback check,
   keyboard/accessibility checks, and visual review at desktop and mobile
   sizes. Performance results are recorded rather than assumed.

## Implementation verification gates

Before connecting live displays, implementation must verify the actual sources
for revenue, credits, performance, global operations, business records,
system health, current runtime work, and ASH events. Existing dashboard code
does not establish that every one of these has a suitable endpoint. Missing
sources remain visibly unavailable until a separately authorized backend
change supplies them.

Before enabling any voice-reactive state, verify whether the application has
microphone capture, streaming audio, and observable ASH activity events. The
currently inspected dashboard only establishes text chat and browser speech
synthesis.

Before introducing 3D assets or packages, confirm React 19 compatibility,
asset provenance/licensing, bundle size, and the target browsers. Keep all
design and implementation changes on the current dashboard product; do not
create a standalone game artifact.
