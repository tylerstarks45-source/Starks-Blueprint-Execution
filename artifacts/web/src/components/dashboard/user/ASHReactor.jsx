import React, { useCallback, useEffect, useState } from 'react';
import HelixLaboratoryScene from './HelixLaboratoryScene.jsx';
import VaultModal from './VaultModal.jsx';

function useReducedMotion() {
  const [reducedMotion, setReducedMotion] = useState(() => (
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ));

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  return reducedMotion;
}

// Backwards-compatible name for the former 2D reactor; this now renders the
// shared Three.js laboratory scene and contains no sample system fallbacks.
export default function ASHReactor({
  systems = [],
  businesses = [],
  credits = null,
  systemsState = 'ready',
  businessState = 'ready',
  creditState = 'ready',
  onOpenASH,
}) {
  const [failed, setFailed] = useState(false);
  const [selectedSystem, setSelectedSystem] = useState(null);
  const reducedMotion = useReducedMotion();
  const setSceneFailed = useCallback((value) => setFailed(value), []);

  return (
    <div className="relative min-h-[420px] h-full w-full">
      <div className={`absolute inset-0 ${selectedSystem ? 'pointer-events-none' : ''}`}>
        {failed ? (
          <div role="status" className="flex h-full min-h-[420px] flex-col items-center justify-center gap-3 px-4 text-center text-sm text-white/70">
            <p>
              3D laboratory unavailable.
              <span className="hidden lg:inline"> Use the ASH panel or dashboard navigation to continue.</span>
              <span className="lg:hidden"> Use ASH chat or dashboard navigation to continue.</span>
            </p>
            <button type="button" className="helix-button lg:hidden" onClick={onOpenASH}>Open ASH chat</button>
          </div>
        ) : (
          <HelixLaboratoryScene
            systems={systems}
            businesses={businesses}
            credits={credits}
            systemsState={systemsState}
            businessState={businessState}
            creditState={creditState}
            reducedMotion={reducedMotion}
            quality="Balanced"
            onOpenAsh={onOpenASH}
            onOpenSystem={setSelectedSystem}
            setFailed={setSceneFailed}
          />
        )}
      </div>
      {selectedSystem && <VaultModal system={selectedSystem} onClose={() => setSelectedSystem(null)} />}
    </div>
  );
}
