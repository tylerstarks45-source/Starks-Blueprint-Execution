import React, { Suspense, useMemo, useRef, useEffect } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Html, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { useNavigate } from 'react-router-dom';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';

function HelixStrands({ reducedMotion, detail = 1 }) {
  const group = useRef(null);
  const strandGeometry = useMemo(() => {
    const make = (offset) => {
      const points = [];
      const segments = 112;
      for (let i = 0; i <= segments; i += 1) {
        const t = i / segments;
        const angle = t * Math.PI * 8 + offset;
        points.push(new THREE.Vector3(Math.cos(angle) * 0.64, (t - 0.5) * 3.75, Math.sin(angle) * 0.64));
      }
      return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), segments, 0.027, 7, false);
    };
    return [make(0), make(Math.PI)];
  }, []);
  const rungs = useMemo(() => Array.from({ length: 27 }, (_, i) => {
    const t = i / 26;
    const angle = t * Math.PI * 8;
    const a = new THREE.Vector3(Math.cos(angle) * 0.64, (t - 0.5) * 3.75, Math.sin(angle) * 0.64);
    const b = new THREE.Vector3(Math.cos(angle + Math.PI) * 0.64, (t - 0.5) * 3.75, Math.sin(angle + Math.PI) * 0.64);
    return { a, b, mid: a.clone().lerp(b, 0.5), length: a.distanceTo(b), rotation: Math.atan2(b.z - a.z, b.x - a.x) };
  }), []);
  useFrame((_, delta) => {
    if (group.current && !reducedMotion && !document.hidden) group.current.rotation.y += delta * 0.16;
  });
  return (
    <group ref={group} position={[0, 0.25, 0]}>
      <mesh geometry={strandGeometry[0]}><meshStandardMaterial color="#a8dcff" emissive="#4f9dcb" emissiveIntensity={0.65} metalness={0.2} roughness={0.22} /></mesh>
      <mesh geometry={strandGeometry[1]}><meshStandardMaterial color="#e8f1f8" emissive="#7ab6d9" emissiveIntensity={0.35} metalness={0.28} roughness={0.3} /></mesh>
      {rungs.filter((_, i) => detail > 0.6 || i % 2 === 0).map((r, i) => (
        <mesh key={i} position={r.mid.toArray()} rotation={[0, r.rotation, Math.PI / 2]} scale={[1, 1, 1]}>
          <cylinderGeometry args={[0.012, 0.012, r.length, 6]} />
          <meshStandardMaterial color={i % 4 === 0 ? '#d6a45f' : '#8395a2'} metalness={0.55} roughness={0.35} />
        </mesh>
      ))}
    </group>
  );
}

function RingStack({ y, scale = 1, reverse = false }) {
  return (
    <group position={[0, y, 0]} rotation={[Math.PI / 2, 0, reverse ? 0.12 : 0]}>
      {[2.75, 3.05, 3.34, 3.72, 4.05].map((r, i) => (
        <mesh key={r} scale={[scale, scale, 1]} position={[0, 0, i * 0.045]}>
          <torusGeometry args={[r, i === 2 ? 0.042 : 0.016, 8, 128]} />
          <meshStandardMaterial color={i === 2 ? '#75818b' : '#3f4a53'} metalness={0.88} roughness={0.24} emissive={i === 2 ? '#314554' : '#111820'} emissiveIntensity={0.35} />
        </mesh>
      ))}
      <mesh scale={[scale, scale, 1]} position={[0, 0, 0.23]}>
        <torusGeometry args={[3.54, 0.014, 6, 128]} />
        <meshBasicMaterial color="#a8dcff" transparent opacity={0.42} />
      </mesh>
    </group>
  );
}

function RoomShell({ detail }) {
  return (
    <group>
      <mesh position={[0, 1.15, 0]}>
        <cylinderGeometry args={[10.55, 10.55, 7.15, 96, 1, true]} />
        <meshPhysicalMaterial color="#52616b" transmission={0.58} transparent opacity={0.16} roughness={0.2} metalness={0.32} side={THREE.DoubleSide} thickness={0.12} />
      </mesh>
      {Array.from({ length: 24 }, (_, i) => {
        const angle = (i / 24) * Math.PI * 2;
        return (
          <group key={`wall-bay-${i}`} position={[Math.sin(angle) * 10.43, 1.1, Math.cos(angle) * 10.43]} rotation={[0, angle, 0]}>
            <mesh position={[0, 0, 0]}><boxGeometry args={[0.055, 6.85, 0.12]} /><meshStandardMaterial color="#46525c" metalness={0.88} roughness={0.26} /></mesh>
            {i % 2 === 0 && <mesh position={[0, 0, -0.06]}><boxGeometry args={[2.58, 6.65, 0.025]} /><meshBasicMaterial color="#a8dcff" transparent opacity={0.018} /></mesh>}
          </group>
        );
      })}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -2.35, 0]} receiveShadow>
        <circleGeometry args={[11, 96]} />
        <meshStandardMaterial color="#12171c" metalness={0.73} roughness={0.31} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -2.32, 0]}>
        <ringGeometry args={[4.1, 10.8, 96]} />
        <meshStandardMaterial color="#20272d" metalness={0.84} roughness={0.28} side={THREE.DoubleSide} />
      </mesh>
      {[5.2, 6.3, 7.6, 9.2].map((r, i) => (
        <mesh key={r} rotation={[-Math.PI / 2, 0, 0]} position={[0, -2.29 + i * 0.005, 0]}>
          <ringGeometry args={[r - 0.012, r + 0.012, 96]} />
          <meshBasicMaterial color={i === 1 ? '#8ebbd3' : '#707e89'} transparent opacity={i === 1 ? 0.42 : 0.2} side={THREE.DoubleSide} />
        </mesh>
      ))}
      <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 5.25, 0]}>
        <circleGeometry args={[11, 96]} />
        <meshStandardMaterial color="#151a20" metalness={0.72} roughness={0.32} side={THREE.DoubleSide} />
      </mesh>
      <RingStack y={5.1} reverse />
      <RingStack y={-2.28} scale={0.9} />
      {Array.from({ length: detail > 0.55 ? 12 : 8 }, (_, i) => {
        const a = (i / (detail > 0.55 ? 12 : 8)) * Math.PI * 2;
        const x = Math.cos(a) * 8.2;
        const z = Math.sin(a) * 8.2;
        return (
          <group key={i} position={[x, 1.25, z]} rotation={[0, -a, 0]}>
            <mesh><cylinderGeometry args={[0.11, 0.14, 7.15, 10]} /><meshStandardMaterial color="#36414a" metalness={0.86} roughness={0.29} /></mesh>
            <mesh position={[0, -3.53, 0]}><cylinderGeometry args={[0.22, 0.22, 0.18, 12]} /><meshStandardMaterial color="#75818a" metalness={0.9} roughness={0.22} /></mesh>
            <mesh position={[0, 3.56, 0]}><cylinderGeometry args={[0.18, 0.18, 0.16, 12]} /><meshStandardMaterial color="#75818a" metalness={0.9} roughness={0.22} /></mesh>
          </group>
        );
      })}
    </group>
  );
}

function Workstations() {
  return (
    <group>
      {[-1, 1].map((side) => (
        <group key={side} position={[side * 5.25, -1.2, 5.25]}>
          <mesh position={[0, 0.42, 0]}><boxGeometry args={[2.75, 0.15, 1.15]} /><meshStandardMaterial color="#303941" metalness={0.82} roughness={0.3} /></mesh>
          {[-1.15, 1.15].map((x) => <mesh key={x} position={[x, -0.05, 0]}><boxGeometry args={[0.09, 0.8, 0.9]} /><meshStandardMaterial color="#4a555e" metalness={0.84} roughness={0.28} /></mesh>)}
          <mesh position={[0, 1.02, -0.3]}><boxGeometry args={[1.18, 0.72, 0.1]} /><meshStandardMaterial color="#48545d" metalness={0.76} roughness={0.25} /></mesh>
          <mesh position={[0, 1.02, -0.235]}><planeGeometry args={[1.03, 0.57]} /><meshBasicMaterial color={side < 0 ? '#17242d' : '#1a252c'} /></mesh>
          <mesh position={[0, 0.79, -0.28]}><boxGeometry args={[0.48, 0.07, 0.26]} /><meshStandardMaterial color="#68747d" metalness={0.82} roughness={0.3} /></mesh>
          <group position={[0, -0.2, 1.25]}>
            <mesh position={[0, 0.42, 0]}><boxGeometry args={[0.92, 0.13, 0.82]} /><meshStandardMaterial color="#252b32" metalness={0.55} roughness={0.56} /></mesh>
            <mesh position={[0, 0.95, -0.32]}><boxGeometry args={[0.92, 0.95, 0.12]} /><meshStandardMaterial color="#1d2328" metalness={0.3} roughness={0.68} /></mesh>
            <mesh position={[0, 0.06, 0]}><cylinderGeometry args={[0.055, 0.055, 0.64, 8]} /><meshStandardMaterial color="#515d66" metalness={0.82} roughness={0.3} /></mesh>
          </group>
        </group>
      ))}
    </group>
  );
}

function CorePodium({ reducedMotion }) {
  const ring = useRef(null);
  useFrame((_, delta) => {
    if (ring.current && !reducedMotion && !document.hidden) ring.current.rotation.y -= delta * 0.08;
  });
  return (
    <group>
      <mesh position={[0, -2.05, 0]}><cylinderGeometry args={[2.3, 2.62, 0.4, 64]} /><meshStandardMaterial color="#303941" metalness={0.9} roughness={0.23} /></mesh>
      <mesh position={[0, -1.78, 0]}><cylinderGeometry args={[2.02, 2.28, 0.22, 64]} /><meshStandardMaterial color="#11161b" metalness={0.88} roughness={0.27} /></mesh>
      <mesh position={[0, -1.6, 0]}><torusGeometry args={[2.02, 0.035, 8, 80]} /><meshBasicMaterial color="#a8dcff" transparent opacity={0.72} /></mesh>
      <group ref={ring} position={[0, 0.1, 0]}>
        {[1.22, 1.38, 1.55].map((r, i) => (
          <mesh key={r} rotation={[Math.PI / 2, 0, 0]} position={[0, (i - 1) * 2.5, 0]}>
            <torusGeometry args={[r, i === 1 ? 0.025 : 0.012, 8, 64]} />
            <meshStandardMaterial color={i === 1 ? '#7c8e9b' : '#647681'} metalness={0.8} roughness={0.25} emissive="#43647a" emissiveIntensity={0.3} />
          </mesh>
        ))}
      </group>
      <mesh position={[0, 0.1, 0]}>
        <cylinderGeometry args={[1.13, 1.13, 3.8, 48, 1, true]} />
        <meshPhysicalMaterial color="#a8dcff" transmission={0.91} transparent opacity={0.22} roughness={0.08} metalness={0.08} side={THREE.DoubleSide} thickness={0.25} />
      </mesh>
      <mesh position={[0, 0.1, 0]}>
        <cylinderGeometry args={[1.1, 1.1, 3.8, 48, 1, true]} />
        <meshBasicMaterial color="#8cc8e8" wireframe transparent opacity={0.035} />
      </mesh>
      <HelixStrands reducedMotion={reducedMotion} />
      <mesh position={[0, -1.79, 0]}><cylinderGeometry args={[1.2, 1.2, 0.12, 48]} /><meshStandardMaterial color="#c28a43" metalness={0.84} roughness={0.25} emissive="#6c3f13" emissiveIntensity={0.38} /></mesh>
      <pointLight position={[0, 0.1, 0]} color="#dba456" intensity={2.2} distance={5.2} />
      <pointLight position={[0, 2.3, 0]} color="#a8dcff" intensity={1.25} distance={5} />
    </group>
  );
}

function PhysicalMonitor({ position, rotation, title, children }) {
  return (
    <group position={position} rotation={rotation}>
      <mesh position={[0, 0, -0.045]}>
        <boxGeometry args={[2.22, 1.35, 0.12]} />
        <meshStandardMaterial color="#303940" metalness={0.82} roughness={0.27} />
      </mesh>
      <mesh position={[0, 0, 0.025]}>
        <planeGeometry args={[2.08, 1.2]} />
        <meshBasicMaterial color="#080d11" />
      </mesh>
      <Html transform position={[0, 0, 0.055]} distanceFactor={4.15} occlude="blending" style={{ pointerEvents: 'auto' }}>
        <section className="helix-display" aria-label={title}>{children}</section>
      </Html>
    </group>
  );
}

function DisplayLink({ to, onNavigate, children }) {
  return (
    <button type="button" className="helix-display-link helix-display-button" onClick={() => onNavigate(to)}>
      {children}
    </button>
  );
}

function LabScene({ systems, businesses, credits, systemsState, businessState, creditState, reducedMotion, quality, active, onOpenAsh, onOpenSystem, onNavigate }) {
  const detail = quality === 'Lightweight' || quality === 'Performance' ? 0.45 : quality === 'Balanced' ? 0.72 : 1;
  const controls = useRef(null);
  const mobile = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767px)').matches;
  const reset = () => { if (controls.current) { controls.current.target.set(0, 0.2, 0); controls.current.object.position.set(0, 3.2, 14.7); controls.current.update(); } };
  const zoom = (amount) => {
    if (!controls.current) return;
    const direction = controls.current.object.position.clone().sub(controls.current.target).normalize();
    const distance = THREE.MathUtils.clamp(controls.current.object.position.distanceTo(controls.current.target) + amount, 9, 23);
    controls.current.object.position.copy(controls.current.target).addScaledVector(direction, distance);
    controls.current.update();
  };
  return (
    <>
      <Canvas className="helix-canvas" frameloop={active ? 'always' : 'never'} dpr={quality === 'Ultra' ? [1, 1.6] : [1, 1.15]} shadows={quality === 'Ultra' || quality === 'High'} camera={{ position: [0, 3.2, 14.7], fov: 43, near: 0.1, far: 80 }} gl={{ antialias: quality === 'Ultra' || quality === 'High', alpha: false, powerPreference: 'high-performance' }}>
        <color attach="background" args={['#080c10']} />
        <fog attach="fog" args={['#080c10', 16, 34]} />
        <ambientLight intensity={0.42} />
        <hemisphereLight color="#b7d2e2" groundColor="#15191e" intensity={0.55} />
        <directionalLight position={[5, 9, 4]} intensity={2.1} color="#d7e7f1" />
        <spotLight position={[-5, 6, 1]} angle={0.56} penumbra={0.65} intensity={70} color="#8ec9e8" distance={22} />
        <spotLight position={[0, 7, -5]} angle={0.65} penumbra={0.7} intensity={55} color="#a8dcff" distance={20} />
        <RoomShell detail={detail} />
        <Workstations />
        <CorePodium reducedMotion={reducedMotion} />
        <PhysicalMonitor position={[-5.45, 0.45, -1.4]} rotation={[0, 0.49, 0]} title="Systems">
          <h2>DEPLOYED SYSTEMS</h2>
          {systemsState === 'loading' ? <><div className="helix-skeleton-line" /><div className="helix-skeleton-line" /></> : systemsState === 'error' ? <p>Systems could not be loaded. Retry from the overview.</p> : systems.length ? <><p className="helix-display-count">{systems.length}</p><p>systems in your workspace</p><div className="helix-display-list">{systems.map((system) => <button key={system.id ?? system.name} type="button" className="helix-display-item helix-display-button" onClick={() => onOpenSystem(system)}><span>{system.name}</span><span>Open vault</span></button>)}</div><DisplayLink to="/systems" onNavigate={onNavigate}>Open systems ↗</DisplayLink></> : <><p>No systems yet. Your deployed systems will appear here.</p><DisplayLink to="/builder" onNavigate={onNavigate}>Build a system ↗</DisplayLink></>}
        </PhysicalMonitor>
        <PhysicalMonitor position={[5.55, 0.4, -1.25]} rotation={[0, -0.49, 0]} title="Business portfolio">
          <h2>BUSINESS PORTFOLIO</h2>
          {businessState === 'loading' ? <><div className="helix-skeleton-line" /><div className="helix-skeleton-line" /></> : businessState === 'error' ? <p>Businesses could not be loaded. Retry from the overview.</p> : businesses.length ? <><p className="helix-display-count">{businesses.length}</p><p>businesses in your portfolio</p><DisplayLink to="/business-portfolio" onNavigate={onNavigate}>View portfolio ↗</DisplayLink></> : <><p>Your business portfolio is ready for its first entry.</p><DisplayLink to="/business-portfolio" onNavigate={onNavigate}>Open portfolio ↗</DisplayLink></>}
        </PhysicalMonitor>
        <PhysicalMonitor position={[-5.2, 1.75, -5.35]} rotation={[0, 0.3, 0]} title="Workspace">
          <h2>WORKSPACE</h2><p>Your tools for building, operating, and connecting systems.</p><DisplayLink to="/workspace" onNavigate={onNavigate}>Enter workspace ↗</DisplayLink>
        </PhysicalMonitor>
        <PhysicalMonitor position={[5.2, 1.72, -5.1]} rotation={[0, -0.3, 0]} title="Credits">
          <h2>ASH CREDITS</h2>
          {creditState === 'loading' ? <div className="helix-skeleton-line" /> : creditState === 'error' ? <p>Balance unavailable. Open credits for details.</p> : credits ? <><p className="helix-display-count">{Number((credits.balance ?? 0) + (credits.walletBalance ?? 0)).toLocaleString()}</p><p>credits available</p><DisplayLink to="/credits" onNavigate={onNavigate}>Manage credits ↗</DisplayLink></> : <p>Credit balance is unavailable.</p>}
        </PhysicalMonitor>
        <group position={[0, 1.1, -6.4]}>
          <mesh><boxGeometry args={[1.45, 0.88, 0.18]} /><meshStandardMaterial color="#353e45" metalness={0.82} roughness={0.26} /></mesh>
          <mesh position={[0, 0, 0.1]}><planeGeometry args={[1.27, 0.7]} /><meshBasicMaterial color="#131d24" /></mesh>
          <Html transform position={[0, 0, 0.12]} distanceFactor={4.1}>
            <button className="helix-button" onClick={onOpenAsh} data-testid="button-open-ash-core">Open ASH chat</button>
          </Html>
        </group>
        {!mobile && <OrbitControls ref={controls} makeDefault target={[0, 0.2, 0]} enablePan={false} enableDamping dampingFactor={0.07} minDistance={9} maxDistance={23} minPolarAngle={0.55} maxPolarAngle={1.57} minAzimuthAngle={-1.05} maxAzimuthAngle={1.05} rotateSpeed={0.48} />}
        <Suspense fallback={null}><mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -2.36, 0]}><circleGeometry args={[10.9, 96]} /><meshBasicMaterial color="#111820" wireframe transparent opacity={0.025} /></mesh></Suspense>
      </Canvas>
      {mobile && <div className="absolute left-2 right-2 top-2 z-10 flex flex-wrap justify-center gap-1" aria-label="Laboratory quick actions">
        <button type="button" className="helix-button" onClick={() => onNavigate('/systems')}>Systems</button>
        <button type="button" className="helix-button" onClick={() => onNavigate('/business-portfolio')}>Portfolio</button>
        <button type="button" className="helix-button" onClick={() => onNavigate('/workspace')}>Workspace</button>
        <button type="button" className="helix-button" onClick={() => onNavigate('/credits')}>Credits</button>
        <button type="button" className="helix-button" onClick={onOpenAsh}>ASH chat</button>
      </div>}
      {!mobile && <div className="absolute right-3 bottom-3 z-10 flex gap-1" aria-label="Scene camera controls">
        <button className="helix-button" onClick={() => zoom(-1.5)} aria-label="Zoom in" data-testid="button-scene-zoom-in"><ZoomIn size={14}/></button>
        <button className="helix-button" onClick={reset} aria-label="Reset camera" data-testid="button-scene-reset"><RotateCcw size={13}/></button>
        <button className="helix-button" onClick={() => zoom(1.5)} aria-label="Zoom out" data-testid="button-scene-zoom-out"><ZoomOut size={14}/></button>
      </div>}
    </>
  );
}

class SceneErrorBoundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function SceneFallback({ onOpenAsh }) {
  return (
    <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[#080c10] px-5 text-center text-sm text-white/70" role="status" data-testid="state-webgl-fallback">
      <p>The 3D laboratory is unavailable in this browser. Your dashboard data is still available below.</p>
      {onOpenAsh && <button type="button" className="helix-button lg:hidden" onClick={onOpenAsh}>Open ASH</button>}
    </div>
  );
}

export default function HelixLaboratoryScene({ onOpenAsh, ...sceneProps }) {
  const host = useRef(null);
  const navigate = useNavigate();
  const [rendererAvailable, setRendererAvailable] = React.useState(null);
  const [contextLost, setContextLost] = React.useState(false);
  const [sceneActive, setSceneActive] = React.useState(true);

  useEffect(() => {
    let context = null;
    try {
      context = document.createElement('canvas').getContext('webgl2');
    } catch {
      // The fallback below keeps the rest of the dashboard available.
    }
    setRendererAvailable(Boolean(context));
    context?.getExtension('WEBGL_lose_context')?.loseContext();
  }, []);

  useEffect(() => {
    const target = host.current;
    if (!target || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(([entry]) => {
      setSceneActive(Boolean(entry?.isIntersecting && entry.intersectionRatio > 0));
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [rendererAvailable]);

  useEffect(() => {
    if (!rendererAvailable) return undefined;
    const canvas = host.current?.querySelector('canvas');
    if (!canvas) return undefined;
    const onLost = (event) => {
      event.preventDefault();
      setContextLost(true);
    };
    const onRestored = () => setContextLost(false);
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);
    return () => {
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
    };
  }, [rendererAvailable]);

  if (rendererAvailable === null) {
    return (
      <div className="absolute inset-0 flex items-center justify-center text-xs text-white/55" role="status" data-testid="state-scene-loading">
        Preparing the 3D display…
      </div>
    );
  }

  if (!rendererAvailable) return <SceneFallback onOpenAsh={onOpenAsh} />;

  return (
    <div ref={host} className="absolute inset-0">
      <SceneErrorBoundary
        fallback={<SceneFallback onOpenAsh={onOpenAsh} />}
      >
        <LabScene {...sceneProps} active={sceneActive} onOpenAsh={onOpenAsh} onNavigate={navigate} />
      </SceneErrorBoundary>
      {contextLost && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[#080c10]/90 px-5 text-center text-sm text-white/75" role="status">
          <p>The 3D view paused after a graphics reset. It will resume if the browser restores the graphics context.</p>
          {onOpenAsh && <button type="button" className="helix-button lg:hidden" onClick={onOpenAsh}>Open ASH</button>}
        </div>
      )}
    </div>
  );
}
