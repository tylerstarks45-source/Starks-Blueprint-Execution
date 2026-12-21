import React, { useEffect, useRef, useState } from 'react';
import RFB from '@novnc/novnc';
import { MonitorX } from 'lucide-react';

/** Genuine noVNC viewport client. It connects only to SGG's ticket-authenticated
 * server-controlled proxy; provider stream URLs and provider credentials are never given to the browser. */
export default function ComputeViewportViewer({ connection, onClose }) {
  const targetRef = useRef(null);
  const [status, setStatus] = useState('connecting');
  const [detail, setDetail] = useState('Opening the server-controlled viewport stream.');

  useEffect(() => {
    if (!connection?.transport?.path || !connection?.connectionTicket || !targetRef.current) return undefined;
    let disposed = false;
    let rfb = null;
    let socket = null;
    try {
      const url = new URL(connection.transport.path, window.location.origin);
      url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      socket = new WebSocket(url, [connection.transport.protocol, `auth.${connection.connectionTicket}`]);
      socket.binaryType = 'arraybuffer';
      rfb = new RFB(targetRef.current, socket, { shared: true });
      rfb.viewOnly = connection.grant?.mode !== 'interactive';
      rfb.scaleViewport = true;
      rfb.resizeSession = false;
      rfb.addEventListener('connect', () => {
        if (disposed) return;
        setStatus('connected');
        setDetail(connection.grant?.mode === 'interactive'
          ? 'Live provider stream connected. Interactive input is forwarded only while you hold compute control.'
          : 'Live provider stream connected in read-only mode.');
      });
      rfb.addEventListener('disconnect', (event) => {
        if (disposed) return;
        setStatus('disconnected');
        setDetail(event.detail?.clean ? 'Viewport stream disconnected cleanly.' : 'Viewport stream ended; reconnect the grant if it is still active.');
      });
      rfb.addEventListener('securityfailure', (event) => {
        if (disposed) return;
        setStatus('failed');
        setDetail(`Viewport security negotiation failed${event.detail?.reason ? `: ${event.detail.reason}` : '.'}`);
      });
      rfb.addEventListener('credentialsrequired', () => {
        if (disposed) return;
        setStatus('failed');
        setDetail('The proxied stream unexpectedly requested credentials. Provider credentials are never exposed to this browser.');
        rfb?.disconnect();
      });
    } catch (error) {
      setStatus('failed');
      setDetail(error instanceof Error ? error.message : 'Unable to open the viewport stream.');
    }
    return () => {
      disposed = true;
      try { rfb?.disconnect(); } catch {}
      try { socket?.close(); } catch {}
    };
  }, [connection]);

  if (!connection) return null;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className={`h-2.5 w-2.5 rounded-full ${status === 'connected' ? 'bg-emerald-400' : status === 'connecting' ? 'bg-amber-300' : 'bg-rose-400'}`} />
            <span className="text-sm font-medium text-white">{status}</span>
          </div>
          <p className="mt-1 text-xs text-white/45">{detail}</p>
        </div>
        {onClose ? <button type="button" className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-white/70 hover:bg-white/10" onClick={onClose}>Close viewer</button> : null}
      </div>
      <div className="relative min-h-[420px] overflow-hidden rounded-xl border border-cyan-300/15 bg-black/70">
        {status === 'failed' ? (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 text-white/50">
            <MonitorX className="h-8 w-8" />
            <span className="text-sm">No live viewport frames are available.</span>
          </div>
        ) : null}
        <div ref={targetRef} className="h-[520px] w-full" data-testid="compute-viewport-viewer" />
      </div>
      <p className="text-xs text-white/35">Only genuine provider frames are rendered. Provider stream URLs, VNC credentials, exact keys, pointer positions and clipboard contents are not exposed in page data.</p>
    </div>
  );
}
