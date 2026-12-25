import React, { Suspense, lazy, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import CommandCenterDashboard from './CommandCenterDashboard.jsx';

const OrbitalRoomPreview = lazy(() => import('./orbital-room/OrbitalRoomPreview.jsx'));

const UserDashboardLayout = () => {
  const location = useLocation();
  const isPreview = new URLSearchParams(location.search).get('orbitalRoom') === 'preview';
  const [dashboardMounted, setDashboardMounted] = useState(() => !isPreview);

  useEffect(() => {
    if (!isPreview) setDashboardMounted(true);
  }, [isPreview]);

  return (
    <>
      {dashboardMounted && (
        <div
          className="genesis-preview__legacy-dashboard"
          style={{ display: isPreview ? 'none' : 'contents' }}
          aria-hidden={isPreview}
          inert={isPreview}
        >
          <CommandCenterDashboard />
        </div>
      )}
      {isPreview && (
      <Suspense fallback={
        <main
          role="status"
          aria-live="polite"
          style={{
            minHeight: '100dvh',
            display: 'grid',
            placeItems: 'center',
            background: '#071018',
            color: '#a9d6dc',
            fontFamily: '"Space Mono", monospace',
            fontSize: 12,
            letterSpacing: '.14em',
          }}
        >
          Preparing orbital room
        </main>
      }>
        <OrbitalRoomPreview />
      </Suspense>
      )}
    </>
  );
};

export default UserDashboardLayout;
