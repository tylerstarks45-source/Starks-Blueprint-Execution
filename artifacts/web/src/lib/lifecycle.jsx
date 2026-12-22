import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Helmet } from 'react-helmet';
import { toast } from 'sonner';
import AuthLayout from '@/components/AuthLayout.jsx';
import { Badge, Card, ErrorBox, Field, Spinner, btn, btnPrimary, input } from '@/components/empire/ui.jsx';

export const lifecycleLinks = [
  ['Workspace', '/workspace'],
  ['Factory', '/factory'],
  ['Economy', '/economy'],
  ['Commerce', '/commerce'],
  ['Acquisition', '/acquisition'],
  ['Operations', '/operations'],
  ['Learning', '/learning'],
  ['Devices', '/devices'],
  ['Compute', '/compute'],
];

export function authHeaders() {
  const token = localStorage.getItem('sbep_auth_token');
  return token
    ? { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }
    : { 'Content-Type': 'application/json' };
}

export async function apiFetch(path, { method = 'GET', body } = {}) {
  const res = await fetch(path, {
    method,
    headers: authHeaders(),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  const text = await res.text();
  if (text) {
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
  }
  if (!res.ok) {
    const message = data?.error ?? data?.message ?? `${method} ${path} failed (${res.status})`;
    const err = new Error(message);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export function asArray(payload, ...keys) {
  if (Array.isArray(payload)) return payload;
  for (const key of keys) {
    if (Array.isArray(payload?.[key])) return payload[key];
  }
  return [];
}

export function useApi(path, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: Boolean(path) });
  const load = useCallback(async () => {
    if (!path) {
      setState({ data: null, error: null, loading: false });
      return;
    }
    setState((current) => ({ ...current, loading: true, error: null }));
    try {
      const data = await apiFetch(path);
      setState({ data, error: null, loading: false });
    } catch (error) {
      setState((current) => ({ ...current, error, loading: false }));
    }
  }, [path]);
  useEffect(() => { load(); }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, reload: load };
}

export function useBusinesses() {
  const result = useApi('/api/businesses', []);
  const businesses = useMemo(() => asArray(result.data, 'businesses', 'data'), [result.data]);
  return { ...result, businesses };
}

export function useIdempotencyKey(prefix) {
  return useMemo(() => `${prefix}-${crypto.randomUUID()}`, [prefix]);
}

export function fmtCents(cents, currency = 'usd') {
  if (cents == null || Number.isNaN(Number(cents))) return '—';
  return `${(Number(cents) / 100).toFixed(2)} ${String(currency ?? 'usd').toUpperCase()}`;
}

export function fmtDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
}

export function toneFor(value) {
  const text = String(value ?? '').toLowerCase();
  if (['active', 'completed', 'complete', 'passed', 'healthy', 'connected', 'success', 'approved', 'live'].some((x) => text.includes(x))) return 'green';
  if (['fail', 'error', 'revoked', 'rejected', 'cancelled', 'canceled', 'blocked'].some((x) => text.includes(x))) return 'rose';
  if (['pending', 'building', 'running', 'test', 'sandbox', 'simulated', 'needs', 'waiting', 'draft', 'imported', 'unverified'].some((x) => text.includes(x))) return 'amber';
  return 'slate';
}

export function StateBadge({ children, tone }) {
  return <Badge tone={tone ?? toneFor(children)}>{children ?? 'unknown'}</Badge>;
}

export function KeyValue({ label, value }) {
  return (
    <div className="min-w-0">
      <div className="text-[10px] uppercase tracking-wider text-white/35">{label}</div>
      <div className="mt-0.5 break-words text-xs text-white/75">{value ?? '—'}</div>
    </div>
  );
}

export function JsonBlock({ value }) {
  if (value == null) return null;
  return (
    <pre className="max-h-64 overflow-auto rounded-lg border border-white/10 bg-black/50 p-3 text-[11px] leading-relaxed text-white/60">
      {JSON.stringify(value, null, 2)}
    </pre>
  );
}

export function DataStatus({ state, empty, children }) {
  if (state?.error) return <ErrorBox>{state.error.message}</ErrorBox>;
  if (state?.loading && !state?.data) return <div className="flex justify-center py-6 text-white/50"><Spinner className="h-5 w-5" /></div>;
  if (!children) return <p className="py-3 text-sm text-white/45">{empty ?? 'No data returned by the server.'}</p>;
  return children;
}

function parseFieldValue(field, value) {
  if (field.type === 'number') return value === '' || value == null ? undefined : Number(value);
  if (field.type === 'checkbox') return Boolean(value);
  if (field.type === 'json') {
    if (value == null || String(value).trim() === '') return undefined;
    return JSON.parse(value);
  }
  if (value === '') return undefined;
  if (field.type === 'select' && Array.isArray(field.options) && field.options.some((option) => typeof option === 'object' && typeof option.value === 'number' && String(option.value) === String(value))) {
    return Number(value);
  }
  return value;
}

const OPERATION_KEY_NAMES = new Set(['idempotencyKey', 'operationKey', 'importKey', 'executionKey', 'activationKey']);

export function ActionForm({ title, description, fields, initialValues = {}, submitLabel = 'Submit', confirm, onSubmit, footer, renderResult, resetKey, resetOnChange = {} }) {
  const initial = useMemo(() => ({ ...initialValues }), [initialValues]);
  const initialSignature = JSON.stringify([resetKey ?? null, Object.fromEntries(Object.entries(initialValues ?? {}).filter(([name]) => !OPERATION_KEY_NAMES.has(name)))]);
  const [values, setValues] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const submittedRef = useRef(false);
  useEffect(() => setValues({ ...initialValues }), [initialSignature]);

  const rotateOperationKeys = (current) => {
    const next = { ...current };
    for (const keyName of OPERATION_KEY_NAMES) {
      if (typeof next[keyName] === 'string' && next[keyName]) next[keyName] = `ui-${crypto.randomUUID()}`;
    }
    return next;
  };
  const setField = (name, value) => setValues((current) => {
    const next = { ...current, [name]: value };
    for (const [dependent, resetValue] of Object.entries(resetOnChange[name] ?? {})) {
      if (resetValue === undefined) delete next[dependent];
      else next[dependent] = resetValue;
    }
    return submittedRef.current && !OPERATION_KEY_NAMES.has(name) ? rotateOperationKeys(next) : next;
  });
  const submit = async (event) => {
    event.preventDefault();
    if (confirm && !window.confirm(confirm)) return;
    setBusy(true); setError(null); setResult(null);
    try {
      const payload = {};
      for (const field of fields) {
        const value = parseFieldValue(field, values[field.name]);
        if (value !== undefined) payload[field.name] = value;
      }
      submittedRef.current = true;
      const response = await onSubmit(payload);
      setResult(response ?? { ok: true });
      setValues((current) => rotateOperationKeys(current));
      toast.success(`${title} completed`);
    } catch (err) {
      setError(err);
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={title}>
      {description && <p className="mb-3 text-xs leading-relaxed text-white/45">{description}</p>}
      <form onSubmit={submit} className="space-y-3">
        <div className="grid gap-3 md:grid-cols-2">
          {fields.map((field) => (
            <div key={field.name} className={field.type === 'textarea' || field.type === 'json' ? 'md:col-span-2' : ''}>
              <Field label={field.label} hint={field.hint}>
                {field.type === 'select' ? (
                  <select className={input} value={values[field.name] ?? ''} onChange={(e) => setField(field.name, e.target.value)} required={field.required}>
                    <option value="">Select…</option>
                    {field.options.map((option) => {
                      const value = typeof option === 'object' ? option.value : option;
                      const label = typeof option === 'object' ? option.label : option;
                      return <option key={value} value={value}>{label}</option>;
                    })}
                  </select>
                ) : field.type === 'textarea' || field.type === 'json' ? (
                  <textarea className={`${input} min-h-24 font-mono text-xs`} value={values[field.name] ?? ''} onChange={(e) => setField(field.name, e.target.value)} required={field.required} placeholder={field.placeholder} />
                ) : field.type === 'checkbox' ? (
                  <input type="checkbox" className="h-4 w-4 accent-cyan-400" checked={Boolean(values[field.name])} onChange={(e) => setField(field.name, e.target.checked)} />
                ) : (
                  <input className={input} type={field.type ?? 'text'} value={values[field.name] ?? ''} onChange={(e) => setField(field.name, e.target.value)} required={field.required} placeholder={field.placeholder} />
                )}
              </Field>
            </div>
          ))}
        </div>
        {error && <ErrorBox>{error.message}</ErrorBox>}
        <div className="flex items-center gap-2">
          <button type="submit" className={btnPrimary} disabled={busy}>{busy ? <Spinner /> : null}{submitLabel}</button>
          {footer}
        </div>
      </form>
      {result && (renderResult ? renderResult(result) : <details className="mt-3"><summary className="cursor-pointer text-xs text-cyan-300">Server response</summary><JsonBlock value={result} /></details>)}
    </Card>
  );
}

export function LifecycleShell({ title, subtitle, icon: Icon, children }) {
  const location = useLocation();
  return (
    <AuthLayout>
      <Helmet><title>{title} | Starks Global Group</title></Helmet>
      <div className="mx-auto max-w-7xl space-y-5 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold text-white">{Icon && <Icon className="h-6 w-6 text-cyan-300" />}{title}</h1>
            <p className="mt-1 max-w-3xl text-sm text-white/50">{subtitle}</p>
          </div>
          <Link to="/dashboard" className={btn}>Command Center</Link>
        </div>
        <nav aria-label="Lifecycle surfaces" className="flex flex-wrap gap-2">
          {lifecycleLinks.map(([label, path]) => (
            <Link key={path} to={path} className={`rounded-full border px-3 py-1 text-xs ${location.pathname === path ? 'border-cyan-400/40 bg-cyan-400/10 text-cyan-200' : 'border-white/10 text-white/55 hover:bg-white/5 hover:text-white'}`}>{label}</Link>
          ))}
        </nav>
        {children}
      </div>
    </AuthLayout>
  );
}
