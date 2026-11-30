import React, { useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Send, Volume2, VolumeX } from 'lucide-react';
import ashFaceUrl from '@/assets/ash-face.jpg';

function authHeaders() {
  const token = typeof window !== 'undefined' ? window.localStorage.getItem('sbep_auth_token') : null;
  return token ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' };
}

export default function ASHAssistantPanel({ userName = 'there' }) {
  const [message, setMessage] = useState('');
  const [reply, setReply] = useState(`Hi ${userName}. What would you like to work through?`);
  const [talking, setTalking] = useState(false);
  const [muted, setMuted] = useState(false);
  const [sending, setSending] = useState(false);

  const speak = useCallback((text) => {
    if (muted || typeof window === 'undefined' || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 0.94;
    utterance.pitch = 1.04;
    utterance.volume = 0.86;
    utterance.onstart = () => setTalking(true);
    utterance.onend = () => setTalking(false);
    utterance.onerror = () => setTalking(false);
    window.speechSynthesis.speak(utterance);
  }, [muted]);

  const send = async () => {
    if (!message.trim() || sending) return;
    const text = message.trim();
    setMessage('');
    setSending(true);
    setReply('Sending your message…');
    try {
      const response = await fetch('/api/ash/chat', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ message: text, context: 'dashboard' }),
      });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      const data = await response.json();
      const result = data.response ?? data.message ?? data.content ?? 'No reply was returned.';
      setReply(result);
      speak(result);
    } catch {
      setReply('The message could not be sent. Check your connection and try again.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col gap-4" style={{ minWidth: 0 }}>
      <header className="flex items-center justify-between">
        <div>
          <p className="text-[9px] uppercase tracking-[0.25em]" style={{ color: '#a8dcff' }}>ASH</p>
          <h2 className="text-[12px] font-bold tracking-[0.1em] text-white/85" style={{ fontFamily: "'Space Mono', monospace", margin: 0 }}>TEXT ASSISTANT</h2>
        </div>
        <span className="text-[8px] uppercase tracking-[0.14em] text-white/45">Conversation</span>
      </header>

      <div style={{ height: 1, background: 'linear-gradient(90deg, rgba(168,220,255,.45), transparent)' }} />

      <div className="relative mx-auto shrink-0" style={{ width: 140, height: 140 }}>
        <div className="absolute inset-0 rounded-full pointer-events-none" style={{ border: '1px solid rgba(168,220,255,.55)', boxShadow: '0 0 20px rgba(168,220,255,.18)' }} />
        <div className="absolute inset-3 rounded-full overflow-hidden" style={{ border: '1px solid rgba(166,176,186,.3)' }}>
          <img src={ashFaceUrl} alt="ASH assistant illustration" className="w-full h-full object-cover object-top" style={{ filter: talking ? 'brightness(1.1)' : 'brightness(.88) saturate(.8)' }} />
          <div className="absolute inset-0 pointer-events-none" style={{ background: 'linear-gradient(180deg,rgba(5,7,10,.02),rgba(5,7,10,.35))' }} />
        </div>
        <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 px-2 py-1 rounded-full text-[7px] uppercase tracking-[.15em] whitespace-nowrap" style={{ background:'#101419',border:'1px solid rgba(168,220,255,.35)',color:'#a8dcff' }}>ASH assistant</span>
      </div>

      <div className="rounded-lg px-3 py-3 text-[11px] text-white/75 leading-relaxed" role="status" aria-live="polite" data-testid="status-ash-reply" style={{ background:'rgba(168,220,255,.045)',border:'1px solid rgba(168,220,255,.12)',minHeight:68 }}>
        {sending ? <span className="text-white/55">{reply}</span> : reply}
      </div>

      <div className="flex items-center gap-2">
        <span className="text-[9px] text-white/40 flex-1">{talking ? 'Browser speech playback' : 'Text chat'}</span>
        <button onClick={() => { if (!muted) window.speechSynthesis?.cancel(); setMuted((value) => !value); }} className="p-2 rounded transition-colors hover:bg-white/10" aria-label={muted ? 'Enable browser speech playback' : 'Mute browser speech playback'} aria-pressed={muted} data-testid="button-ash-speech-toggle" style={{ color: muted ? 'rgba(255,255,255,.35)' : '#a8dcff' }}>
          {muted ? <VolumeX size={14}/> : <Volume2 size={14}/>}
        </button>
      </div>
      <div className="flex gap-2">
        <input
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send(); } }}
          placeholder="Write a message to ASH"
          aria-label="Message for ASH"
          className="flex-1 text-[11px] rounded-lg px-3 py-2 outline-none"
          data-testid="input-ash-message"
          style={{ background:'rgba(168,220,255,.05)',border:'1px solid rgba(168,220,255,.2)',color:'rgba(255,255,255,.9)',caretColor:'#a8dcff' }}
        />
        <button onClick={send} disabled={sending || !message.trim()} aria-label="Send message to ASH" data-testid="button-send-ash-message" className="w-10 min-w-10 h-10 rounded-lg flex items-center justify-center transition-colors disabled:opacity-35" style={{ background:'rgba(168,220,255,.12)',border:'1px solid rgba(168,220,255,.35)',color:'#a8dcff' }}>
          <Send size={14}/>
        </button>
      </div>
      <p className="text-[9px] leading-relaxed text-white/35 m-0">Speech uses your browser’s built-in playback. This panel does not listen to microphone input.</p>
      <Link to="/ash-intelligence" className="flex items-center justify-center gap-2 w-full py-2.5 rounded-lg text-[9px] font-bold uppercase tracking-widest transition-colors hover:bg-white/10" data-testid="link-ash-intelligence" style={{ border:'1px solid rgba(168,220,255,.2)',color:'rgba(168,220,255,.85)' }}>
        ASH intelligence <ArrowUpRight size={12}/>
      </Link>
    </div>
  );
}
