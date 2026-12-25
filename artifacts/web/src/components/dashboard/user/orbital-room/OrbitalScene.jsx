import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Entity } from '@playcanvas/react';
import { Camera, Light, Render } from '@playcanvas/react/components';
import { useApp, useAppEvent, useMaterial, useTexture } from '@playcanvas/react/hooks';
import {
  CULLFACE_FRONT,
  Color,
  Mesh,
  MeshInstance,
  SHADOW_PCF3_32F,
  SphereGeometry,
  StandardMaterial,
  TONEMAP_ACES2,
  TorusGeometry,
} from 'playcanvas';
import reactorPlatformUrl from '@/assets/reactor-platform.jpg?url';
import {
  createBrushedMetalNormal,
  createOrbitalEnvironmentAtlas,
  createStarfieldTexture,
} from './earthTextures.js';
import { createEarthTextures, createMedallionTextures } from './earthAssets.js';
import {
  createAtmosphereLimbMaterial,
  createEarthCloudMaterial,
  createEarthSurfaceMaterial,
  createSunCoronaMaterial,
} from './earthShaders.js';
import { ORBITAL_ROOM_ANCHORS } from './orbitalRoomContracts.js';

// Right-hand sunrise in camera space. Earth rotates independently beneath this fixed light.
const SUN_DIR = [0.76, 0.19, 0.62];
const PODIUM_Z = ORBITAL_ROOM_ANCHORS.podiumBase[2];
const DEFAULT_CAM_POS = [0, 2.45, 5.05];
const DEFAULT_CAM_ROT = [-5.5, 0, 0];
// The simulation is deliberately time-compressed; Earth completes a turn in 15
// minutes, the cloud deck in 13 minutes, and the camera drift in 4 minutes.
const EARTH_ROTATION_DEGREES_PER_SECOND = 360 / (15 * 60);
const CLOUD_ROTATION_DEGREES_PER_SECOND = 360 / (12 * 60);
const ORBITAL_VIEW_RATE = (2 * Math.PI) / (4 * 60);
const CAMERA_ORBIT_OFFSET = { x: 0.18, y: 0.06, z: 0.085, yaw: 1.45, pitch: 0.42 };
const STATIC_BATCH_GROUP_ID = 937;
const QUALITY_SETTINGS = {
  high: { shadowResolution: 1024, castShadows: true },
  balanced: { shadowResolution: 512, castShadows: true },
  low: { shadowResolution: 0, castShadows: false },
};

function getGpuRenderer(device) {
  try {
    const gl = device?.gl;
    if (!gl) return 'unavailable';
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(debugInfo?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) || 'unknown');
  } catch {
    return 'unavailable';
  }
}

function Box({ name, position, scale, rotation = [0, 0, 0], material, castShadows = true, receiveShadows = true }) {
  return (
    <Entity name={name} position={position} scale={scale} rotation={rotation}>
      <Render
        type="box"
        material={material}
        castShadows={castShadows}
        receiveShadows={receiveShadows}
        batchGroupId={STATIC_BATCH_GROUP_ID}
      />
    </Entity>
  );
}

function Cylinder({ name, position, scale, rotation = [0, 0, 0], material, castShadows = true, receiveShadows = true }) {
  return (
    <Entity name={name} position={position} scale={scale} rotation={rotation}>
      <Render
        type="cylinder"
        material={material}
        castShadows={castShadows}
        receiveShadows={receiveShadows}
        batchGroupId={STATIC_BATCH_GROUP_ID}
      />
    </Entity>
  );
}

/**
 * Precision thin architectural ring using TorusGeometry with explicit ringRadius
 * and tubeRadius.
 */
function PrecisionRing({
  name,
  position = [0, 0, 0],
  ringRadius = 1.0,
  tubeRadius = 0.04,
  segments = 64,
  sides = 16,
  material,
  castShadows = false,
  receiveShadows = true,
}) {
  const app = useApp();
  const entityRef = useRef(null);

  useEffect(() => {
    const entity = entityRef.current;
    if (!app?.graphicsDevice || !entity || !material) return undefined;
    const device = app.graphicsDevice;

    const mesh = Mesh.fromGeometry(
      device,
      new TorusGeometry({ tubeRadius, ringRadius, segments, sides }),
    );
    const mi = new MeshInstance(mesh, material);
    if (!entity.render) {
      entity.addComponent('render', {
        meshInstances: [mi],
        castShadows,
        receiveShadows,
      });
    } else {
      entity.render.meshInstances = [mi];
    }
    entity.render.batchGroupId = STATIC_BATCH_GROUP_ID;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try {
        if (entity.render) entity.render.meshInstances = [];
      } catch {}
      if (!device._destroyed) {
        try { mesh.destroy(); } catch {}
      }
    };
    device.on('destroy', cleanup);
    return () => {
      device.off('destroy', cleanup);
      cleanup();
    };
  }, [app, material, ringRadius, tubeRadius, segments, sides, castShadows, receiveShadows]);

  return <Entity name={name} position={position} ref={entityRef} />;
}

/**
 * High-segment 64x64 procedural SphereGeometry for smooth Earth horizon,
 * cloud deck, atmospheric limb, and starfield dome.
 */
function HighResSphere({ name, position = [0, 0, 0], rotation = [0, 0, 0], scale = [1, 1, 1], material, entityRef }) {
  const app = useApp();
  const localRef = useRef(null);
  const transformKey = JSON.stringify([position, rotation, scale]);
  const stableTransform = useMemo(() => ({
    position: [...position],
    rotation: [...rotation],
    scale: [...scale],
  }), [transformKey]);

  useEffect(() => {
    const entity = localRef.current;
    if (!app?.graphicsDevice || !entity || !material) return undefined;
    const device = app.graphicsDevice;

    const mesh = Mesh.fromGeometry(
      device,
      new SphereGeometry({ radius: 0.5, latitudeBands: 64, longitudeBands: 64 }),
    );
    const mi = new MeshInstance(mesh, material);
    if (!entity.render) {
      entity.addComponent('render', {
        meshInstances: [mi],
        castShadows: false,
        receiveShadows: false,
      });
    } else {
      entity.render.meshInstances = [mi];
    }

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try {
        if (entity.render) entity.render.meshInstances = [];
      } catch {}
      if (!device._destroyed) {
        try { mesh.destroy(); } catch {}
      }
    };
    device.on('destroy', cleanup);
    return () => {
      device.off('destroy', cleanup);
      cleanup();
    };
  }, [app, material]);

  return (
    <Entity
      name={name}
      position={stableTransform.position}
      rotation={stableTransform.rotation}
      scale={stableTransform.scale}
      ref={(node) => {
        localRef.current = node;
        if (entityRef) entityRef.current = node;
      }}
    />
  );
}

export default function OrbitalScene({
  isMobile = false,
  parallaxEnabled = true,
  boundary = null,
  onRendererReady = null,
  debugQuality = null,
}) {
  const app = useApp();
  if (app?.batcher && !app.batcher.getGroupById(STATIC_BATCH_GROUP_ID)) {
    app.batcher.addGroup('genesis-orbital-static-architecture', false, 80, STATIC_BATCH_GROUP_ID);
  }
  const [resources, setResources] = useState(null);
  const qualityTestOverride =
    import.meta.env.DEV && Object.prototype.hasOwnProperty.call(QUALITY_SETTINGS, debugQuality)
      ? debugQuality
      : null;
  const qualityTestOverrideRef = useRef(qualityTestOverride);
  qualityTestOverrideRef.current = qualityTestOverride;
  const [qualityTier, setQualityTier] = useState(() => qualityTestOverride || (isMobile ? 'balanced' : 'high'));

  const cameraRef = useRef(null);
  const directionalLightRef = useRef(null);
  const earthRef = useRef(null);
  const cloudRef = useRef(null);
  const centerAnchorRef = useRef(null);

  const motionAllowed = useRef(true);
  const pointerTarget = useRef({ x: 0, y: 0 });
  const pointerSmooth = useRef({ x: 0, y: 0 });
  const orbitalPhase = useRef(0);
  const lastMotionTimestamp = useRef(null);
  const lightningState = useRef({ nextFlashAt: 2.2, timer: 0, activeUntil: 0, isFlashing: false });
  const performanceState = useRef({
    samples: [],
    startedAt: 0,
    lastReportAt: 0,
    lastTierChangeAt: 0,
    slowWindows: 0,
    fastWindows: 0,
    tier: qualityTestOverride || (isMobile ? 'balanced' : 'high'),
  });

  useEffect(() => {
    if (!boundary) return undefined;
    boundary.setCenterAnchorEntity(centerAnchorRef.current);
    boundary.setCameraResetHandler(() => {
      pointerTarget.current.x = 0;
      pointerTarget.current.y = 0;
      pointerSmooth.current.x = 0;
      pointerSmooth.current.y = 0;
      orbitalPhase.current = 0;
      lastMotionTimestamp.current = performance.now();
      if (cameraRef.current) {
        cameraRef.current.setLocalPosition(...DEFAULT_CAM_POS);
        cameraRef.current.setLocalEulerAngles(...DEFAULT_CAM_ROT);
      }
    });
    return () => {
      boundary.setCenterAnchorEntity(null);
      boundary.setCameraResetHandler(null);
    };
  }, [boundary]);

  useEffect(() => {
    if (!app || !qualityTestOverride) return;
    const perf = performanceState.current;
    perf.tier = qualityTestOverride;
    setQualityTier(qualityTestOverride);
    perf.lastTierChangeAt = performance.now();
    perf.slowWindows = 0;
    perf.fastWindows = 0;
    const settings = QUALITY_SETTINGS[qualityTestOverride];
    const light = directionalLightRef.current?.light;
    if (light) {
      light.castShadows = settings.castShadows;
      if (settings.castShadows) light.shadowResolution = settings.shadowResolution;
    }
    onRendererReady?.({
      deviceType: app.graphicsDevice.deviceType,
      quality: qualityTestOverride,
      fps: null,
      gpuRenderer: getGpuRenderer(app.graphicsDevice),
    });
  }, [app, onRendererReady, qualityTestOverride]);

  useEffect(() => {
    if (!app || !resources) return undefined;
    let active = true;
    const timer = window.setTimeout(() => {
      if (active && !app.graphicsDevice._destroyed) {
        app.batcher.generate([STATIC_BATCH_GROUP_ID]);
      }
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [app, resources]);

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => {
      motionAllowed.current = !query.matches;
      if (query.matches) {
        pointerTarget.current.x = 0;
        pointerTarget.current.y = 0;
      }
    };
    sync();
    query.addEventListener?.('change', sync);
    return () => query.removeEventListener?.('change', sync);
  }, []);

  useEffect(() => {
    if (!parallaxEnabled || isMobile) {
      pointerTarget.current.x = 0;
      pointerTarget.current.y = 0;
      return undefined;
    }
    const onMove = (event) => {
      if (!motionAllowed.current) return;
      const nx = (event.clientX / Math.max(window.innerWidth, 1)) * 2 - 1;
      const ny = (event.clientY / Math.max(window.innerHeight, 1)) * 2 - 1;
      pointerTarget.current.x = Math.max(-1, Math.min(1, nx));
      pointerTarget.current.y = Math.max(-1, Math.min(1, ny));
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [parallaxEnabled, isMobile]);

  useEffect(() => {
    if (!app) return undefined;
    const onResize = () => app.resizeCanvas();
    window.addEventListener('resize', onResize, { passive: true });
    app.resizeCanvas();
    return () => window.removeEventListener('resize', onResize);
  }, [app]);

  useEffect(() => {
    if (!app) return undefined;
    let renderingStopped = false;
    let priorAutoRender = app.autoRender;
    const stopRenderingWhenHidden = () => {
      if (document.hidden && !renderingStopped) {
        priorAutoRender = app.autoRender;
        app.autoRender = false;
        renderingStopped = true;
      } else if (!document.hidden && renderingStopped && !app.graphicsDevice?._destroyed) {
        app.autoRender = priorAutoRender;
        app.renderNextFrame = true;
        renderingStopped = false;
      }
    };
    document.addEventListener('visibilitychange', stopRenderingWhenHidden);
    stopRenderingWhenHidden();
    return () => {
      document.removeEventListener('visibilitychange', stopRenderingWhenHidden);
      if (renderingStopped && !app.graphicsDevice?._destroyed) {
        app.autoRender = priorAutoRender;
        app.renderNextFrame = true;
      }
    };
  }, [app]);

  useEffect(() => {
    if (!app?.graphicsDevice) return undefined;
    const device = app.graphicsDevice;
    const gpuRenderer = getGpuRenderer(device);

    app.scene.ambientLight = new Color(0.18, 0.20, 0.24);
    app.scene.exposure = 1.24;

    // Keep envAtlas for realistic PBR reflections on chrome, brushed steel, and bronze,
    // while disabling the Skybox layer so deep space is rendered by our crisp starfield dome.
    const envAtlas = createOrbitalEnvironmentAtlas(device);
    app.scene.envAtlas = envAtlas;
    app.scene.skyboxIntensity = 0.95;
    const skyboxLayer = app.scene.layers.getLayerByName('Skybox');
    const priorSkyboxEnabled = skyboxLayer?.enabled;
    if (skyboxLayer) skyboxLayer.enabled = false;

    const starMap = createStarfieldTexture(device, isMobile);
    const brushedNormal = createBrushedMetalNormal(device);

    // Direct StandardMaterial for the starfield dome (front-culled, unlit) so stars render crisply
    const starDomeMat = new StandardMaterial();
    starDomeMat.diffuse = new Color(0, 0, 0);
    starDomeMat.emissive = new Color(1, 1, 1);
    starDomeMat.emissiveMap = starMap;
    starDomeMat.useLighting = false;
    starDomeMat.useFog = false;
    starDomeMat.useSkybox = false;
    starDomeMat.cull = CULLFACE_FRONT;
    starDomeMat.depthWrite = false;
    starDomeMat.update();

    const sunCoronaMat = createSunCoronaMaterial();

    setResources({
      starMap,
      starDomeMat,
      brushedNormal,
      sunCoronaMat,
    });

    let earthTex = null;
    let medallionTex = null;
    let earthMat = null;
    let cloudMat = null;
    let atmosphereMat = null;
    let disposed = false;
    const softwareRenderer = /swiftshader|llvmpipe|software/i.test(gpuRenderer);
    Promise.all([
      createEarthTextures(device, isMobile || softwareRenderer),
      createMedallionTextures(device, isMobile || softwareRenderer),
    ]).then(([loadedEarthTextures, loadedMedallionTextures]) => {
      if (disposed || device._destroyed) {
        for (const texture of Object.values(loadedEarthTextures)) texture.destroy();
        loadedMedallionTextures.albedoMap.destroy();
        loadedMedallionTextures.normalMap.destroy();
        return;
      }
      earthTex = loadedEarthTextures;
      medallionTex = loadedMedallionTextures;
      earthMat = createEarthSurfaceMaterial(earthTex.dayMap, earthTex.nightMap, SUN_DIR);
      cloudMat = createEarthCloudMaterial(earthTex.cloudMap, SUN_DIR);
      atmosphereMat = createAtmosphereLimbMaterial(SUN_DIR);
      setResources((previous) => ({
        ...previous,
        medallionTex,
        earthMat,
        cloudMat,
        atmosphereMat,
      }));
    }).catch((error) => {
      if (!disposed) {
        console.error('[Project Genesis] Failed to load local Earth or relief textures.', error);
      }
    });

    if (typeof onRendererReady === 'function') {
      const initialTier = qualityTestOverrideRef.current
        || (/swiftshader|llvmpipe|software/i.test(gpuRenderer) ? 'low' : isMobile ? 'balanced' : 'high');
      onRendererReady({
        deviceType: device.deviceType,
        webgpuDetected: Boolean(typeof navigator !== 'undefined' && navigator.gpu),
        quality: initialTier,
        fps: null,
        gpuRenderer,
      });
    }
    const now = performance.now();
    performanceState.current = {
      samples: [],
      startedAt: now,
      lastReportAt: now,
      lastTierChangeAt: now,
      slowWindows: 0,
      fastWindows: 0,
      tier: qualityTestOverrideRef.current
        || (/swiftshader|llvmpipe|software/i.test(gpuRenderer) ? 'low' : isMobile ? 'balanced' : 'high'),
    };
    setQualityTier((current) => (current === performanceState.current.tier ? current : performanceState.current.tier));
    const initialQualitySettings = QUALITY_SETTINGS[performanceState.current.tier];
    const initialLight = directionalLightRef.current?.light;
    if (initialLight) {
      initialLight.castShadows = initialQualitySettings.castShadows;
      if (initialQualitySettings.castShadows) {
        initialLight.shadowResolution = initialQualitySettings.shadowResolution;
      }
    }

    const disposeAll = () => {
      if (disposed) return;
      disposed = true;
      try {
        if (app.scene && app.scene.envAtlas === envAtlas) {
          app.scene.envAtlas = null;
        }
        if (skyboxLayer && priorSkyboxEnabled !== undefined) {
          skyboxLayer.enabled = priorSkyboxEnabled;
        }
      } catch {}
      if (!device._destroyed) {
        try { envAtlas.destroy(); } catch {}
        try { starMap.destroy(); } catch {}
        try { starDomeMat.destroy(); } catch {}
        try { brushedNormal.destroy(); } catch {}
        try { sunCoronaMat.destroy(); } catch {}
        if (earthTex) {
          try { earthTex.dayMap.destroy(); } catch {}
          try { earthTex.nightMap.destroy(); } catch {}
          try { earthTex.cloudMap.destroy(); } catch {}
        }
        if (medallionTex) {
          try { medallionTex.albedoMap.destroy(); } catch {}
          try { medallionTex.normalMap.destroy(); } catch {}
        }
        try { earthMat?.destroy(); } catch {}
        try { cloudMat?.destroy(); } catch {}
        try { atmosphereMat?.destroy(); } catch {}
      }
    };

    device.on('destroy', disposeAll);
    return () => {
      device.off('destroy', disposeAll);
      disposeAll();
    };
  }, [app, isMobile, onRendererReady]);

  useAppEvent('update', (dt) => {
    const perf = performanceState.current;
    const now = performance.now();
    if (dt > 0 && Number.isFinite(dt)) {
      perf.samples.push(Math.min(dt * 1000, 2000));
      if (perf.samples.length > 90) perf.samples.shift();
    }

    if (now - perf.lastReportAt >= 2500 && perf.samples.length >= 3) {
      const sorted = [...perf.samples].sort((a, b) => a - b);
      const p75 = sorted[Math.floor((sorted.length - 1) * 0.75)];
      const mean = perf.samples.reduce((sum, ms) => sum + ms, 0) / perf.samples.length;
      const fps = Math.max(1, Math.round(1000 / mean));
      perf.lastReportAt = now;

      if (typeof onRendererReady === 'function') {
        onRendererReady({
          deviceType: app.graphicsDevice.deviceType,
          webgpuDetected: Boolean(typeof navigator !== 'undefined' && navigator.gpu),
          quality: perf.tier,
          gpuRenderer: getGpuRenderer(app.graphicsDevice),
          fps,
          frameTimeP75: Math.round(p75),
          cpuUpdateMs: Math.round(app.stats.cpuUpdateTime * 10) / 10,
          cpuRenderMs: Math.round(app.stats.cpuRenderTime * 10) / 10,
          gpuFrameMs: Number.isFinite(app.stats.gpuFrameTime) ? Math.round(app.stats.gpuFrameTime * 10) / 10 : null,
          drawCalls: app.stats.drawCalls.total,
        });
      }

      // Drop quality only after a sustained slow window; require several fast
      // windows before restoring quality to avoid oscillation.
      if (!qualityTestOverride && now - perf.startedAt > 5000 && now - perf.lastTierChangeAt > 4500) {
        const tiers = ['high', 'balanced', 'low'];
        const index = tiers.indexOf(perf.tier);
        let nextIndex = index;
        if (p75 > 48) {
          perf.slowWindows += 1;
          perf.fastWindows = 0;
          nextIndex = Math.min(tiers.length - 1, index + 1);
        } else if (p75 > 32) {
          perf.slowWindows += 1;
          perf.fastWindows = 0;
          if (perf.slowWindows >= 2) nextIndex = Math.min(tiers.length - 1, index + 1);
        } else if (p75 < 22) {
          perf.fastWindows += 1;
          perf.slowWindows = 0;
          if (perf.fastWindows >= 3) nextIndex = Math.max(0, index - 1);
        } else {
          perf.slowWindows = 0;
          perf.fastWindows = 0;
        }

        if (nextIndex !== index) {
          perf.tier = tiers[nextIndex];
          setQualityTier(perf.tier);
          perf.lastTierChangeAt = now;
          perf.slowWindows = 0;
          perf.fastWindows = 0;
          const settings = QUALITY_SETTINGS[perf.tier];
          const light = directionalLightRef.current?.light;
          if (light) {
            light.castShadows = settings.castShadows;
            if (settings.castShadows) light.shadowResolution = settings.shadowResolution;
          }
          if (typeof onRendererReady === 'function') {
            onRendererReady({
              deviceType: app.graphicsDevice.deviceType,
              webgpuDetected: Boolean(typeof navigator !== 'undefined' && navigator.gpu),
              quality: perf.tier,
              gpuRenderer: getGpuRenderer(app.graphicsDevice),
              fps,
              frameTimeP75: Math.round(p75),
              cpuUpdateMs: Math.round(app.stats.cpuUpdateTime * 10) / 10,
              cpuRenderMs: Math.round(app.stats.cpuRenderTime * 10) / 10,
              gpuFrameMs: Number.isFinite(app.stats.gpuFrameTime) ? Math.round(app.stats.gpuFrameTime * 10) / 10 : null,
              drawCalls: app.stats.drawCalls.total,
            });
          }
        }
      }
    }

    const frameDelta = Math.max(0, Number.isFinite(dt) ? dt : 0);
    const elapsedSeconds = lastMotionTimestamp.current === null
      ? frameDelta
      : Math.max(0, (now - lastMotionTimestamp.current) / 1000);
    lastMotionTimestamp.current = now;
    const motionDelta = motionAllowed.current ? Math.min(elapsedSeconds, 0.25) : 0;
    const smooth = Math.min(1, Math.min(elapsedSeconds, 0.25) * 4.5);
    const tx = motionAllowed.current && parallaxEnabled && !isMobile ? pointerTarget.current.x : 0;
    const ty = motionAllowed.current && parallaxEnabled && !isMobile ? pointerTarget.current.y : 0;

    pointerSmooth.current.x += (tx - pointerSmooth.current.x) * smooth;
    pointerSmooth.current.y += (ty - pointerSmooth.current.y) * smooth;

    if (motionAllowed.current) {
      orbitalPhase.current = (orbitalPhase.current + motionDelta * ORBITAL_VIEW_RATE) % (Math.PI * 2);
    }
    const orbitX = Math.sin(orbitalPhase.current);
    const orbitY = Math.cos(orbitalPhase.current);

    if (cameraRef.current) {
      cameraRef.current.setLocalPosition(
        DEFAULT_CAM_POS[0] + pointerSmooth.current.x * 0.22 + orbitX * CAMERA_ORBIT_OFFSET.x,
        DEFAULT_CAM_POS[1] - pointerSmooth.current.y * 0.09 + orbitY * CAMERA_ORBIT_OFFSET.y,
        DEFAULT_CAM_POS[2] + orbitY * CAMERA_ORBIT_OFFSET.z,
      );
      cameraRef.current.setLocalEulerAngles(
        DEFAULT_CAM_ROT[0] - pointerSmooth.current.y * 1.4 + orbitX * CAMERA_ORBIT_OFFSET.pitch,
        -pointerSmooth.current.x * 2.0 + orbitX * CAMERA_ORBIT_OFFSET.yaw,
        0,
      );
    }

    if (motionDelta <= 0) return;

    // rotateLocal uses degrees; the orbital phase below uses radians.
    if (earthRef.current) earthRef.current.rotateLocal(0, motionDelta * EARTH_ROTATION_DEGREES_PER_SECOND, 0);
    if (cloudRef.current) cloudRef.current.rotateLocal(0, motionDelta * CLOUD_ROTATION_DEGREES_PER_SECOND, 0);

    // Occasional localized dark-side storm lightning
    if (resources?.cloudMat) {
      const ls = lightningState.current;
      ls.timer += motionDelta;
      if (!ls.isFlashing && ls.timer >= ls.nextFlashAt) {
        ls.activeUntil = ls.timer + 0.14 + Math.random() * 0.09;
        ls.nextFlashAt = ls.timer + 8 + Math.random() * 10;
        const lx = -0.60 - Math.random() * 0.28;
        const ly = 0.08 + Math.random() * 0.36;
        const lz = 0.52 + Math.random() * 0.34;
        resources.cloudMat.setParameter('uLightningDir', [lx, ly, lz]);
        resources.cloudMat.setParameter('uLightningIntensity', 0.88);
        ls.isFlashing = true;
      } else if (ls.isFlashing && ls.timer >= ls.activeUntil) {
        resources.cloudMat.setParameter('uLightningIntensity', 0);
        ls.isFlashing = false;
      }
    }
  });

  // Physically based PlayCanvas StandardMaterials
  const darkBrushedSteel = useMaterial({
    diffuse: '#18202b',
    useMetalness: true,
    metalness: 0.80,
    gloss: 0.58,
    normalMap: resources?.brushedNormal || undefined,
    bumpiness: 0.38,
  });

  const heavySupportSteel = useMaterial({
    diffuse: '#0f141c',
    useMetalness: true,
    metalness: 0.86,
    gloss: 0.54,
    normalMap: resources?.brushedNormal || undefined,
    bumpiness: 0.45,
  });

  const blackChrome = useMaterial({
    diffuse: '#0d121a',
    useMetalness: true,
    metalness: 0.95,
    gloss: 0.90,
  });

  const recessedPanelMat = useMaterial({
    diffuse: '#222d3b',
    useMetalness: true,
    metalness: 0.70,
    gloss: 0.48,
    normalMap: resources?.brushedNormal || undefined,
    bumpiness: 0.32,
  });

  const warmBronze = useMaterial({
    diffuse: '#c2965b',
    useMetalness: true,
    metalness: 0.88,
    gloss: 0.76,
    emissive: '#2a1c0b',
  });

  const subtleAmberGlow = useMaterial({
    diffuse: '#e0a45c',
    emissive: '#a86d28',
    useMetalness: true,
    metalness: 0.45,
    gloss: 0.68,
  });

  const podiumCyanAccent = useMaterial({
    diffuse: '#34d2eb',
    emissive: '#14a6c7',
    useMetalness: true,
    metalness: 0.25,
    gloss: 0.82,
  });

  const consoleGlass = useMaterial({
    diffuse: '#0b222b',
    emissive: '#04202a',
    useMetalness: true,
    metalness: 0.32,
    gloss: 0.94,
  });

  const medallionFloorMat = useMaterial({
    diffuse: '#594327',
    diffuseMap: resources?.medallionTex?.albedoMap || undefined,
    normalMap: resources?.medallionTex?.normalMap || undefined,
    bumpiness: 0.86,
    useMetalness: true,
    metalness: 0.72,
    gloss: 0.58,
  });

  // Preserved original reactor-platform.jpg asset inlaid inside the podium's recessed center core pit
  const preservedReactorTex = useTexture(reactorPlatformUrl);
  const podiumCorePitMat = useMaterial({
    diffuse: '#7bb5c4',
    diffuseMap: preservedReactorTex.asset?.resource || undefined,
    emissive: '#0c2633',
    emissiveMap: preservedReactorTex.asset?.resource || undefined,
    useMetalness: true,
    metalness: 0.45,
    gloss: 0.75,
  });

  const previewCubeMat = useMaterial({
    diffuse: '#111c24',
    emissive: '#06323b',
    useMetalness: true,
    metalness: 0.56,
    gloss: 0.78,
  });
  const previewCubeHighlightMat = useMaterial({
    diffuse: '#5d4527',
    emissive: '#0a252a',
    useMetalness: true,
    metalness: 0.72,
    gloss: 0.84,
  });

  const windowBays = useMemo(() => {
    const radius = 9.4;
    return [-78, -58, -38, 38, 58, 78].map((deg, i) => {
      const rad = (deg * Math.PI) / 180;
      const x = Math.sin(rad) * radius;
      const z = PODIUM_Z - Math.cos(rad) * radius;
      return { i, deg, x, z };
    });
  }, []);

  const ceilingTrusses = useMemo(() => {
    return Array.from({ length: 12 }, (_, i) => {
      const deg = i * 30;
      const rad = (deg * Math.PI) / 180;
      return {
        i,
        deg,
        x: Math.sin(rad) * 5.6,
        z: PODIUM_Z - Math.cos(rad) * 5.6,
      };
    });
  }, []);

  const podiumRibs = useMemo(() => {
    return Array.from({ length: 16 }, (_, i) => {
      const deg = i * 22.5;
      const rad = (deg * Math.PI) / 180;
      return {
        i,
        deg,
        x: Math.sin(rad) * 1.91,
        z: Math.cos(rad) * 1.91,
      };
    });
  }, []);

  const previewCubeBlocks = useMemo(() => {
    const blocks = [];
    const count = 5;
    for (let x = 0; x < count; x += 1) {
      for (let y = 0; y < count; y += 1) {
        for (let z = 0; z < count; z += 1) {
          const edge = x === 0 || x === count - 1 || y === 0 || y === count - 1 || z === 0 || z === count - 1;
          const sparse = ((x * 7 + y * 11 + z * 13) % 6) === 0;
          if (!edge && !sparse) continue;
          blocks.push({
            key: `${x}-${y}-${z}`,
            position: [(x - 2) * 0.24, (y - 2) * 0.24, (z - 2) * 0.24],
            accent: (x + y + z) % 5 === 0,
          });
        }
      }
    }
    return blocks;
  }, []);

  const activeQualitySettings = QUALITY_SETTINGS[qualityTier] ?? QUALITY_SETTINGS.high;

  return (
    <Entity name="genesis-orbital-room-root">
      {/* Eye-level forward camera frames both cockpit consoles, a clear Earth horizon and overhead aperture. */}
      <Entity name="room-camera" ref={cameraRef} position={DEFAULT_CAM_POS} rotation={DEFAULT_CAM_ROT}>
        <Camera
          fov={isMobile ? 72 : 54}
          nearClip={0.1}
          farClip={185}
          toneMapping={TONEMAP_ACES2}
          clearColor="#010308"
        />
      </Entity>

      {/* Warm solar key from the image-right side; weather and flashes remain simulated. */}
      <Entity name="orbital-sun-key" ref={directionalLightRef} rotation={[34, 48, 0]}>
        <Light
          type="directional"
          color="#ffedd6"
          intensity={2.1}
          castShadows={activeQualitySettings.castShadows}
          shadowType={SHADOW_PCF3_32F}
          shadowResolution={activeQualitySettings.castShadows ? activeQualitySettings.shadowResolution : 512}
          shadowDistance={24}
          shadowBias={0.25}
          normalOffsetBias={0.04}
        />
      </Entity>

      {/* Cool interior Earthshine bounce fill */}
      <Entity name="earthshine-interior-fill" position={[0, 3.1, -5.2]}>
        <Light type="omni" color="#68b6e6" intensity={1.05} range={18} />
      </Entity>

      {/* Grazing warm architectural light highlighting the winged bronze medallion relief */}
      <Entity name="medallion-foreground-key" position={[0, 2.8, 1.4]}>
        <Light type="omni" color="#f0d3a6" intensity={1.65} range={14} />
      </Entity>

      {/* Warm amber recessed console & corner accent fills */}
      <Entity name="port-bronze-fill" position={[-2.8, 1.9, 2.5]}>
        <Light type="omni" color="#dc9f5c" intensity={1.1} range={10} />
      </Entity>
      <Entity name="starboard-bronze-fill" position={[2.8, 1.9, 2.5]}>
        <Light type="omni" color="#e4ab68" intensity={1.12} range={10} />
      </Entity>

      {/* Restrained cyan podium energy uplight */}
      <Entity name="podium-cyan-light" position={[0, 1.05, PODIUM_Z]}>
        <Light type="omni" color="#2ccae8" intensity={0.46} range={5.2} />
      </Entity>

      {/* Deep-space starfield dome */}
      {resources?.starDomeMat && (
        <HighResSphere
          name="starfield-dome"
          position={[0, 0, -10]}
          scale={[155, 155, 155]}
          material={resources.starDomeMat}
        />
      )}

      {/* Right-horizon sunlight corona kissing Earth's sunlit limb */}
      {resources?.sunCoronaMat && (
        <Entity name="right-horizon-sun" position={[8.0, 6.0, -4.0]} rotation={[90, -20, 0]} scale={[3.5, 3.5, 1]}>
          <Render type="plane" material={resources.sunCoronaMat} castShadows={false} receiveShadows={false} />
        </Entity>
      )}

      {/* Vast spherical Earth sweeping full-width across the panoramic windows with curved blue limb, continents, night lights & simulated hurricanes */}
      <Entity name="orbital-earth-group" position={[0, -15.5, -36.0]} rotation={[8, 85, -7]}>
        {resources?.earthMat && (
          <HighResSphere name="earth-surface" scale={[63.0, 63.0, 63.0]} material={resources.earthMat} entityRef={earthRef} />
        )}
        {resources?.cloudMat && (
          <HighResSphere name="earth-clouds-storms" scale={[63.84, 63.84, 63.84]} material={resources.cloudMat} entityRef={cloudRef} />
        )}
        {resources?.atmosphereMat && (
          <HighResSphere name="earth-atmospheric-limb" scale={[64.2, 64.2, 64.2]} material={resources.atmosphereMat} />
        )}
      </Entity>

      {/* ─── CIRCULAR ORBITAL STATION DECK & WINGED BRONZE CLASSICAL MEDALLION ─── */}
      <Cylinder name="station-circular-deck" position={[0, -0.18, PODIUM_Z]} scale={[47.2, 0.36, 47.2]} material={darkBrushedSteel} castShadows={false} />
      <PrecisionRing name="outer-deck-bronze-trim" position={[0, 0.025, PODIUM_Z]} ringRadius={8.9} tubeRadius={0.055} material={warmBronze} />
      <PrecisionRing name="mid-deck-steel-seam" position={[0, 0.02, PODIUM_Z]} ringRadius={7.8} tubeRadius={0.045} material={heavySupportSteel} />

      {/* Expanded black & bronze engraved circular floor medallion featuring high-relief classical wings clearly visible around the podium */}
      <Cylinder name="medallion-raised-black-chrome-backing" position={[0, 0.012, PODIUM_Z + 2.7]} scale={[20.4, 0.10, 20.4]} material={blackChrome} castShadows={false} />
      <PrecisionRing name="medallion-outer-machined-bronze-bevel" position={[0, 0.075, PODIUM_Z + 2.7]} ringRadius={10.02} tubeRadius={0.075} material={warmBronze} />
      <Entity name="winged-bronze-floor-medallion" position={[0, 0.078, PODIUM_Z + 2.7]} scale={[20.0, 1, 20.0]}>
        <Render
          type="plane"
          material={medallionFloorMat}
          castShadows={false}
          receiveShadows
          batchGroupId={STATIC_BATCH_GROUP_ID}
        />
      </Entity>

      {/* ─── CURVED SEGMENTED PANORAMIC WINDOWS & LAYERED ANGLED STEEL SUPPORTS (UNOBSTRUCTED VIEW OF EARTH & STARS) ─── */}
      {windowBays.map(({ i, deg, x, z }) => (
        <Entity key={`bay-${i}`} name={`panoramic-bay-${i + 1}`} position={[x, 0, z]} rotation={[0, -deg, 0]}>
          {/* Lower industrial bulkhead + recessed panel + warm amber under-sill cove + bronze sill */}
          <Box name={`lower-bulkhead-${i + 1}`} position={[0, 0.42, 0]} scale={[2.68, 0.84, 0.56]} material={darkBrushedSteel} />
          <Box name={`lower-recess-panel-${i + 1}`} position={[0, 0.42, 0.25]} scale={[2.12, 0.52, 0.14]} material={recessedPanelMat} />
          <Box name={`lower-amber-cove-${i + 1}`} position={[0, 0.76, 0.31]} scale={[1.92, 0.026, 0.03]} material={subtleAmberGlow} castShadows={false} />
          <Box name={`lower-bronze-sill-${i + 1}`} position={[0, 0.86, 0.16]} scale={[2.64, 0.06, 0.38]} material={warmBronze} />

          {/* Heavy layered angled structural steel rib + inner flange + bronze inlay + sill/header gussets */}
          <Box name={`heavy-support-rib-${i + 1}`} position={[1.31, 3.12, 0.06]} scale={[0.30, 5.48, 0.62]} rotation={[4, 0, 0]} material={heavySupportSteel} />
          <Box name={`support-inner-flange-${i + 1}`} position={[1.31, 3.12, 0.32]} scale={[0.14, 5.10, 0.18]} rotation={[4, 0, 0]} material={darkBrushedSteel} />
          <Box name={`support-bronze-strip-${i + 1}`} position={[1.31, 3.12, 0.42]} scale={[0.048, 4.72, 0.035]} rotation={[4, 0, 0]} material={warmBronze} />
          <Box name={`support-base-gusset-${i + 1}`} position={[1.31, 1.04, 0.38]} scale={[0.36, 0.38, 0.30]} material={heavySupportSteel} />
          <Box name={`support-top-gusset-${i + 1}`} position={[1.31, 5.20, 0.34]} scale={[0.36, 0.36, 0.30]} material={heavySupportSteel} />

          {/* Upper bulkhead header + warm amber cove strip */}
          <Box name={`upper-bulkhead-${i + 1}`} position={[0, 5.62, 0.06]} scale={[2.72, 0.62, 0.70]} material={darkBrushedSteel} />
          <Box name={`upper-amber-accent-${i + 1}`} position={[0, 5.34, 0.37]} scale={[1.85, 0.035, 0.04]} material={subtleAmberGlow} castShadows={false} />
        </Entity>
      ))}

      {/* Approved, static preview cube; the reserved ASH anchor below remains empty. */}
      <Entity name="visual-only-preview-cube" position={[0, 2.78, PODIUM_Z - 1.6]} rotation={[18, 28, 8]}>
        {previewCubeBlocks.map(({ key, position, accent }) => (
          <Box
            key={key}
            name={`preview-cube-block-${key}`}
            position={position}
            scale={[0.20, 0.20, 0.20]}
            material={accent ? previewCubeHighlightMat : previewCubeMat}
            castShadows={false}
            receiveShadows={false}
          />
        ))}
      </Entity>

      {/* ─── OVERHEAD CONCENTRIC MECHANICAL RINGS & COFFERED CEILING DIRECTLY ABOVE PODIUM ─── */}
      <Entity name="overhead-mechanical-assembly" position={[0, 0, PODIUM_Z]}>
        <PrecisionRing name="ceiling-outer-ring" position={[0, 5.36, 0]} ringRadius={6.2} tubeRadius={0.22} material={heavySupportSteel} />
        <PrecisionRing name="ceiling-mid-step" position={[0, 5.26, 0]} ringRadius={5.4} tubeRadius={0.14} material={darkBrushedSteel} />
        <PrecisionRing name="ceiling-bronze-ring" position={[0, 5.18, 0]} ringRadius={4.75} tubeRadius={0.095} material={warmBronze} />
        <PrecisionRing name="ceiling-inner-collar" position={[0, 5.04, 0]} ringRadius={3.35} tubeRadius={0.15} material={darkBrushedSteel} />
        <PrecisionRing name="ceiling-cyan-optical-ring" position={[0, 4.94, 0]} ringRadius={3.0} tubeRadius={0.034} material={podiumCyanAccent} />
        <Cylinder name="ceiling-central-cap" position={[0, 5.60, 0]} scale={[6.2, 0.24, 6.2]} material={heavySupportSteel} castShadows={false} />
      </Entity>

      {ceilingTrusses.map(({ i, deg, x, z }) => (
        <Box
          key={`truss-${i}`}
          name={`ceiling-radial-truss-${i + 1}`}
          position={[x, 5.46, z]}
          scale={[0.26, 0.34, 6.6]}
          rotation={[0, -deg, 0]}
          material={heavySupportSteel}
        />
      ))}

      {/* ─── TIERED ROUND BLACK CHROME CENTRAL PODIUM ─── */}
      <Entity name="central-command-podium" position={[0, 0, PODIUM_Z]}>
        <Cylinder name="podium-tier-1" position={[0, 0.09, 0]} scale={[4.4, 0.18, 4.4]} material={blackChrome} />
        <PrecisionRing name="podium-bronze-ring-1" position={[0, 0.18, 0]} ringRadius={2.21} tubeRadius={0.036} material={warmBronze} />

        <Cylinder name="podium-tier-2" position={[0, 0.28, 0]} scale={[3.72, 0.22, 3.72]} material={darkBrushedSteel} />
        {podiumRibs.map(({ i, deg, x, z }) => (
          <Box
            key={`rib-${i}`}
            name={`podium-drum-rib-${i + 1}`}
            position={[x, 0.28, z]}
            scale={[0.045, 0.20, 0.045]}
            rotation={[0, deg, 0]}
            material={warmBronze}
          />
        ))}

        <Cylinder name="podium-tier-3" position={[0, 0.49, 0]} scale={[3.04, 0.22, 3.04]} material={blackChrome} />
        <PrecisionRing name="podium-cyan-energy-ring" position={[0, 0.60, 0]} ringRadius={1.53} tubeRadius={0.03} material={podiumCyanAccent} />
        <PrecisionRing name="podium-upper-bronze-bezel" position={[0, 0.614, 0]} ringRadius={1.34} tubeRadius={0.038} material={warmBronze} />

        {/* Preserved reactor-platform.jpg asset inlaid inside the recessed center core pit */}
        <Entity name="podium-preserved-core-inlay" position={[0, 0.608, 0]} scale={[2.42, 1, 2.42]}>
          <Render
            type="plane"
            material={podiumCorePitMat}
            castShadows={false}
            receiveShadows
            batchGroupId={STATIC_BATCH_GROUP_ID}
          />
        </Entity>

        {/* Reserved empty center anchor for future Phase 3 ASH instanced core & speaking face */}
        <Entity
          name="ash-center-anchor"
          ref={centerAnchorRef}
          position={[0, ORBITAL_ROOM_ANCHORS.ashCenterAnchor[1], 0]}
        />
      </Entity>

      {/* ─── TWIN DETAILED PHYSICAL FOREGROUND CONSOLES FRAMING LOWER LEFT & RIGHT CORNERS ─── */}
      {[-1, 1].map((side) => (
        <Entity
          key={`fg-console-${side}`}
          name={side < 0 ? 'port-foreground-console' : 'starboard-foreground-console'}
           position={[side * 2.35, 0, 2.00]}
           rotation={[0, side * -34, 0]}
        >
          {/* Heavy industrial pedestal base & angled support column */}
           <Box name={`console-base-${side}`} position={[0, 0.14, 0]} scale={[2.18, 0.30, 1.08]} material={heavySupportSteel} />
          <Box name={`console-column-${side}`} position={[0, 0.60, -0.05]} scale={[1.28, 0.68, 0.58]} material={darkBrushedSteel} />
          <Box name={`console-side-cheek-l-${side}`} position={[-0.86, 0.98, 0.04]} scale={[0.10, 0.36, 0.92]} rotation={[18, 0, 0]} material={heavySupportSteel} />
          <Box name={`console-side-cheek-r-${side}`} position={[0.86, 0.98, 0.04]} scale={[0.10, 0.36, 0.92]} rotation={[18, 0, 0]} material={heavySupportSteel} />

          {/* Main black-chrome angled instrument deck */}
           <Box name={`console-deck-${side}`} position={[0, 1.04, 0.04]} scale={[2.04, 0.22, 1.02]} rotation={[18, 0, 0]} material={blackChrome} />
           <Box name={`console-recess-${side}`} position={[0, 1.155, 0.02]} scale={[1.72, 0.04, 0.72]} rotation={[18, 0, 0]} material={recessedPanelMat} />
           <Box name={`console-glass-status-surface-${side}`} position={[0, 1.195, -0.03]} scale={[1.14, 0.028, 0.40]} rotation={[18, 0, 0]} material={consoleGlass} castShadows={false} />

          {/* Raised upper cowl lip + warm bronze front bevel */}
           <Box name={`console-upper-cowl-${side}`} position={[0, 1.24, -0.34]} scale={[2.02, 0.16, 0.18]} rotation={[18, 0, 0]} material={heavySupportSteel} />
           <Box name={`console-bronze-trim-${side}`} position={[0, 1.11, 0.48]} scale={[2.04, 0.048, 0.05]} rotation={[18, 0, 0]} material={warmBronze} />
           <Box name={`console-bronze-cowl-${side}`} position={[0, 1.31, -0.28]} scale={[1.92, 0.028, 0.035]} rotation={[18, 0, 0]} material={warmBronze} />

          {/* Tactile physical instrument module banks */}
          <Box name={`console-bank-left-${side}`} position={[-0.40, 1.19, 0.02]} scale={[0.52, 0.05, 0.36]} rotation={[18, 0, 0]} material={heavySupportSteel} />
          <Box name={`console-bank-right-${side}`} position={[0.38, 1.19, 0.02]} scale={[0.56, 0.05, 0.36]} rotation={[18, 0, 0]} material={heavySupportSteel} />
           {[-0.68, -0.28, 0.18, 0.58].map((dialX, index) => (
             <Cylinder
               key={`dial-${side}-${index}`}
               name={`console-rotary-control-${side}-${index}`}
               position={[dialX, 1.27, 0.28]}
               scale={[0.12, 0.08, 0.12]}
               material={index % 2 === 0 ? warmBronze : blackChrome}
               castShadows={false}
             />
           ))}
           <Cylinder
             name={`console-master-knob-${side}`}
             position={[side * 0.72, 1.28, -0.18]}
             scale={[0.21, 0.10, 0.21]}
             material={heavySupportSteel}
             castShadows={false}
           />
           <Cylinder
             name={`console-master-knob-center-${side}`}
             position={[side * 0.72, 1.335, -0.18]}
             scale={[0.105, 0.025, 0.105]}
             material={warmBronze}
             castShadows={false}
           />

          {/* Restrained warm amber & cyan instrument status slits */}
          <Box name={`console-amber-seam-${side}`} position={[side * -0.40, 1.21, 0.26]} scale={[0.48, 0.018, 0.026]} rotation={[18, 0, 0]} material={subtleAmberGlow} castShadows={false} />
          <Box name={`console-cyan-seam-${side}`} position={[side * 0.38, 1.21, 0.26]} scale={[0.40, 0.018, 0.026]} rotation={[18, 0, 0]} material={podiumCyanAccent} castShadows={false} />
        </Entity>
      ))}
    </Entity>
  );
}
