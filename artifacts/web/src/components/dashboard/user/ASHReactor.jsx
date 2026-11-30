import React, { useCallback, useState } from 'react';
import HelixLaboratoryScene from './HelixLaboratoryScene.jsx';

// Backwards-compatible name for the former 2D reactor; this now renders the
// shared Three.js laboratory scene and contains no sample system fallbacks.
export default function ASHReactor({ systems = [], onOpenASH }) {
  const [failed, setFailed] = useState(false);
  const setSceneFailed = useCallback((value) => setFailed(value), []);
  return (
    <div className="relative min-h-[420px] h-full w-full">
      {failed
        ? <div role="status" className="flex h-full min-h-[420px] items-center justify-center text-sm text-white/70">3D laboratory unavailable. Use the dashboard navigation to continue.</div>
        : <HelixLaboratoryScene systems={systems} businesses={[]} credits={null} systemsState="ready" businessState="ready" creditState="ready" reducedMotion={false} quality="Balanced" onOpenAsh={onOpenASH} setFailed={setSceneFailed} />}
    </div>
  );
}
