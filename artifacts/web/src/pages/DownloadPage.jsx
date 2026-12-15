import React from 'react';
import { Helmet } from 'react-helmet';
import { Link } from 'react-router-dom';
import { MonitorDown } from 'lucide-react';
import { usePwaInstall } from '@/contexts/PwaInstallContext.jsx';
import { btn, btnPrimary } from '@/components/empire/ui.jsx';
import { downloadControlAgent } from '@/lib/controlAgentDownload.js';

const nativeDownloads = [
  ['Windows', import.meta.env.VITE_DESKTOP_WINDOWS_DOWNLOAD_URL],
  ['macOS', import.meta.env.VITE_DESKTOP_MACOS_DOWNLOAD_URL],
  ['Linux', import.meta.env.VITE_DESKTOP_LINUX_DOWNLOAD_URL],
].flatMap(([platform, value]) => {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return [{ platform, url: url.href }];
  } catch { /* show only configured HTTPS downloads */ }
  return [];
});

export default function DownloadPage() {
  const { installed, canInstall, install } = usePwaInstall();

  return (
    <main className="min-h-screen bg-slate-950 px-5 py-12 text-white">
      <Helmet><title>Install Starks Global Group</title></Helmet>
      <div className="mx-auto max-w-2xl space-y-6">
        <Link to="/" className="text-sm text-cyan-200 underline">Starks Global Group</Link>
        <h1 className="flex items-center gap-3 text-3xl font-semibold"><MonitorDown aria-hidden="true" className="h-8 w-8 text-cyan-300" /> Install Starks Global Group</h1>
        <section className="space-y-3 rounded-xl border border-white/15 bg-white/5 p-5">
          <h2 className="text-xl font-medium">Install from your browser</h2>
          <p className="text-sm text-white/75">Open Starks in its own desktop window. Sign in to use the platform and your ASH conversation.</p>
          {installed ? <p role="status" className="text-sm text-emerald-200">Starks is installed.</p> : canInstall ? (
            <button type="button" className={btnPrimary} onClick={install}>Install web app</button>
          ) : (
            <p className="text-sm text-white/65">In Chrome or Edge, use the browser menu to install this site as an app. In Safari on Mac, choose File → Add to Dock.</p>
          )}
        </section>
        <section className="space-y-3 rounded-xl border border-white/15 bg-white/5 p-5">
          <h2 className="text-xl font-medium">Scoped desktop control agent</h2>
          <p className="text-sm text-white/75">Development foundation for explicitly paired devices. It supports only system information, opening a credential-free URL, and showing a notification; it does not provide hidden or unrestricted access to shell, files, credentials, screen, mouse, or keyboard.</p>
          <p className="text-sm text-white/65">Node.js 18 or newer is required. After downloading, sign in and open Devices, choose Prepare desktop device, then create a single-use pairing code.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={btn} onClick={downloadControlAgent}>Download reference agent</button>
            <Link to="/devices" className={btn}>Open Devices</Link>
          </div>
        </section>
        <section className="space-y-2 rounded-xl border border-white/15 bg-white/5 p-5">
          <h2 className="text-xl font-medium">Native desktop app</h2>
          {nativeDownloads.length > 0 ? (
            <>
              <p className="text-sm text-white/75">The desktop app opens the Starks website in its own window.</p>
              <ul className="flex flex-wrap gap-2">
                {nativeDownloads.map(({ platform, url }) => (
                  <li key={platform}><a href={url} className={btn}>Download for {platform}</a></li>
                ))}
              </ul>
            </>
          ) : <p className="text-sm text-white/75">Signed native installers are pending release.</p>}
        </section>
        <Link to="/dashboard" className={btn}>Open dashboard</Link>
      </div>
    </main>
  );
}
