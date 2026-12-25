import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Application } from '@playcanvas/react';
import { DEVICETYPE_WEBGL2 } from 'playcanvas';
import OrbitalScene from './OrbitalScene.jsx';
import OrbitalRoomHud from './hud/OrbitalRoomHud.jsx';
import { createOrbitalRoomBoundary } from './orbitalRoomContracts.js';
import './orbital-room.css';

function probeGraphicsCapabilities() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { webgl2: false, webgpu: false };
  }
  const webgpu = Boolean(navigator?.gpu);
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2', { failIfMajorPerformanceCaveat: false });
    if (!gl) return { webgl2: false, webgpu };
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { webgl2: true, webgpu };
  } catch {
    return { webgl2: false, webgpu };
  }
}

function Fallback({ reason }) {
  return (
    <main className="genesis-preview genesis-preview--fallback" data-testid="orbital-room-fallback">
      <header className="genesis-preview__header">
        <div className="genesis-preview__identity">
          <span className="genesis-preview__seal" aria-hidden="true">SG</span>
          <span>
            <strong>STARKS GLOBAL GROUP</strong>
            <small>PROJECT GENESIS · ORBITAL ROOM</small>
          </span>
        </div>
        <Link to="/dashboard" className="genesis-preview__return" data-testid="link-return-dashboard">
          Return to dashboard
        </Link>
      </header>
      <section className="genesis-preview__fallback-content" role="status" aria-live="polite">
        <span className="genesis-preview__eyebrow">LOCAL RENDERER CHECK</span>
        <h1>The orbital room requires WebGL 2.</h1>
        <p>{reason}</p>
        <p className="genesis-preview__fallback-note">
          Your standard command center remains completely intact and accessible via Return to dashboard.
        </p>
      </section>
      <div className="genesis-preview__fallback-mark" aria-hidden="true">
        <span /><span /><span />
      </div>
    </main>
  );
}

export default function OrbitalRoomPreview() {
  const [capabilities] = useState(probeGraphicsCapabilities);
  const [contextState, setContextState] = useState('ready');
  const [bootError, setBootError] = useState(false);
  const [rendererInfo, setRendererInfo] = useState({
    deviceType: 'webgl2',
    webgpuDetected: capabilities.webgpu,
    quality: 'high',
    fps: null,
  });
  const [isMobile, setIsMobile] = useState(() => (typeof window !== 'undefined' ? window.innerWidth < 768 : false));
  const [parallaxEnabled, setParallaxEnabled] = useState(true);
  const viewportRef = useRef(null);
  const rendererBootedRef = useRef(false);

  const boundary = useMemo(() => createOrbitalRoomBoundary(), []);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const sync = () => setIsMobile(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  useEffect(() => {
    if (!capabilities.webgl2) return undefined;
    const host = viewportRef.current;
    if (!host) return undefined;

    let observedCanvas = null;
    let timer = null;
    const onLost = (event) => {
      event.preventDefault();
      setContextState('lost');
    };
    const onRestored = () => setContextState('ready');

    const attach = () => {
      const canvas = host.querySelector('canvas');
      if (!canvas || canvas === observedCanvas) return false;
      observedCanvas = canvas;
      canvas.addEventListener('webglcontextlost', onLost, false);
      canvas.addEventListener('webglcontextrestored', onRestored, false);
      return true;
    };

    attach();
    const observer = new MutationObserver(attach);
    observer.observe(host, { childList: true, subtree: true });
    timer = window.setTimeout(() => {
      if (!rendererBootedRef.current) setBootError(true);
    }, 9000);

    return () => {
      observer.disconnect();
      if (timer) window.clearTimeout(timer);
      if (observedCanvas) {
        observedCanvas.removeEventListener('webglcontextlost', onLost, false);
        observedCanvas.removeEventListener('webglcontextrestored', onRestored, false);
      }
    };
  }, [capabilities.webgl2]);

  const handleRendererReady = useCallback((info) => {
    rendererBootedRef.current = true;
    setRendererInfo(info);
  }, []);

  const handleResetView = useCallback(() => {
    boundary.resetCamera();
  }, [boundary]);

  if (!capabilities.webgl2) {
    return (
      <Fallback reason="WebGL 2 is unavailable in this browser or hardware configuration. Enable hardware acceleration or open the preview in a WebGL 2 capable browser." />
    );
  }

  if (bootError) {
    return (
      <Fallback reason="The local PlayCanvas renderer could not initialize. Your regular command center has not been modified." />
    );
  }

  const qualityPixelRatio = {
    high: isMobile ? 1 : 1.25,
    balanced: isMobile ? 0.85 : 1,
    low: 0.7,
  }[rendererInfo.quality] ?? (isMobile ? 0.85 : 1);
  const maxPixelRatio = Math.min(
    typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    qualityPixelRatio,
  );

  const rendererBadge =
    contextState === 'lost'
      ? 'Restoring graphics context'
      : `${rendererInfo.deviceType === 'webgpu' ? 'WebGPU' : 'WebGL 2'} · ${rendererInfo.quality} · PlayCanvas 2.24${Number.isFinite(rendererInfo.fps) ? ` · ${rendererInfo.fps} FPS` : ''}`;

  return (
    <main className="genesis-preview" data-testid="orbital-room-preview">
      <div
        ref={viewportRef}
        className="genesis-preview__viewport"
        aria-label="Project Genesis orbital room preview"
      >
        <Application
          className="genesis-preview__canvas"
          deviceTypes={[DEVICETYPE_WEBGL2]}
          maxPixelRatio={maxPixelRatio}
          graphicsDeviceOptions={{ antialias: true, alpha: false, powerPreference: 'high-performance' }}
        >
          <OrbitalScene
            isMobile={isMobile}
            parallaxEnabled={parallaxEnabled}
            boundary={boundary}
            onRendererReady={handleRendererReady}
          />
        </Application>

        <div className="genesis-preview__vignette" aria-hidden="true" />
        <OrbitalRoomHud />

        <header className="genesis-preview__header">
          <div className="genesis-preview__identity">
            <span className="genesis-preview__seal" aria-hidden="true">SG</span>
            <span>
              <strong>STARKS GLOBAL GROUP</strong>
              <small>PROJECT GENESIS · ORBITAL ROOM</small>
            </span>
          </div>
          <div className="genesis-preview__header-meta">
            <span
              className={`genesis-preview__renderer ${contextState === 'lost' ? 'is-lost' : ''}`}
              role="status"
              data-testid="status-renderer"
              data-quality={rendererInfo.quality}
              data-fps={rendererInfo.fps ?? ''}
              data-frame-time-p75={rendererInfo.frameTimeP75 ?? ''}
              data-draw-calls={rendererInfo.drawCalls ?? ''}
              title={[
                `Quality: ${rendererInfo.quality}`,
                `FPS: ${rendererInfo.fps ?? 'measuring'}`,
                `75th percentile frame time: ${rendererInfo.frameTimeP75 ?? 'measuring'} ms`,
                `Draw calls: ${rendererInfo.drawCalls ?? 'measuring'}`,
                `CPU update/render: ${rendererInfo.cpuUpdateMs ?? '—'}/${rendererInfo.cpuRenderMs ?? '—'} ms`,
                `GPU frame: ${rendererInfo.gpuFrameMs ?? 'unavailable'} ms`,
              ].join(' · ')}
            >
              <i aria-hidden="true" />
              {rendererBadge}
            </span>
            {!isMobile && (
              <>
                <button
                  type="button"
                  className="genesis-preview__action"
                  onClick={() => setParallaxEnabled((v) => !v)}
                  data-testid="button-toggle-parallax"
                  aria-pressed={parallaxEnabled}
                >
                  {parallaxEnabled ? 'Parallax: On' : 'Parallax: Off'}
                </button>
                <button
                  type="button"
                  className="genesis-preview__action"
                  onClick={handleResetView}
                  data-testid="button-reset-view"
                >
                  Reset view
                </button>
              </>
            )}
            <Link to="/dashboard" className="genesis-preview__return" data-testid="link-return-dashboard">
              Return to dashboard
            </Link>
          </div>
        </header>

        {contextState === 'lost' && (
          <div className="genesis-preview__context-message" role="alert">
            Graphics context interrupted. Attempting to restore the orbital room.
          </div>
        )}

        <div className="genesis-preview__caption" aria-hidden="true">
          <span>GENESIS OBSERVATION DECK</span>
          <i />
          <span>ROOM ENVIRONMENT PREVIEW</span>
        </div>
      </div>
    </main>
  );
}
