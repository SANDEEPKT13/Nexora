import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchBackendHealth } from '../api/health.js';
import { config } from '../config/env.js';
import { useAuth } from '../context/AuthContext.jsx';
import { StatusBadge } from '../components/StatusBadge.jsx';

const PILLARS = [
  {
    title: 'Per-Room Roles',
    description:
      'One account can interview in one session and join as a candidate in another — enforced on the backend.',
  },
  {
    title: 'Consent-Gated AI',
    description:
      'Both participants explicitly opt in before transcription or AI evaluation begins. Revocation stops AI instantly.',
  },
  {
    title: 'Gateway Isolation',
    description:
      'Browsers speak only to the Express gateway. Internal AI workflows remain isolated behind authenticated HTTP.',
  },
];

function deriveStatusPresentation(health) {
  if (health.loading) {
    return {
      tone: 'checking',
      badge: 'Checking',
      summary: 'Contacting Express health endpoint...',
    };
  }

  if (!health.reachable) {
    return {
      tone: 'offline',
      badge: 'Offline',
      summary: health.errorMessage || 'Unable to reach Express server.',
    };
  }

  if (health.data?.status === 'ok') {
    return {
      tone: 'ok',
      badge: 'Connected',
      summary: 'Express API and MongoDB are healthy and ready.',
    };
  }

  return {
    tone: 'degraded',
    badge: 'Degraded',
    summary: 'Express API is reachable, but MongoDB is not connected.',
  };
}

export function LandingPage() {
  const { isAuthenticated, user } = useAuth();
  const [health, setHealth] = useState({
    loading: true,
    reachable: false,
    httpStatus: null,
    data: null,
    errorMessage: '',
    checkedAt: null,
  });

  const checkHealth = useCallback(async () => {
    setHealth((prev) => ({ ...prev, loading: true, errorMessage: '' }));
    const result = await fetchBackendHealth();
    setHealth({
      loading: false,
      reachable: result.reachable,
      httpStatus: result.httpStatus,
      data: result.data,
      errorMessage: result.errorMessage || '',
      checkedAt: new Date().toLocaleTimeString(),
    });
  }, []);

  useEffect(() => {
    checkHealth();
  }, [checkHealth]);

  const statusView = deriveStatusPresentation(health);
  const dbState = health.data?.database?.state ?? (health.loading ? 'checking' : 'unavailable');

  return (
    <div className="min-h-screen px-6 py-10 sm:py-16">
      <div className="mx-auto max-w-5xl">
        <header className="flex items-center justify-between border-b border-slate-800/80 pb-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-500/15 text-sm font-bold text-sky-300 ring-1 ring-sky-400/30">
              N
            </div>
            <span className="text-lg font-semibold tracking-tight text-white">
              {config.appName} <span className="text-slate-400 font-normal">2.0</span>
            </span>
          </div>
          <div className="flex items-center gap-3">
            {isAuthenticated ? (
              <Link
                to="/dashboard"
                className="rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
              >
                Dashboard{user?.name ? ` · ${user.name.split(' ')[0]}` : ''}
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
                >
                  Sign in
                </Link>
                <Link
                  to="/register"
                  className="rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
                >
                  Get started
                </Link>
              </>
            )}
          </div>
        </header>

        <main className="mt-14 grid gap-10 lg:grid-cols-12 lg:items-start">
          <section className="lg:col-span-7">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-sky-400">
              Human-Centered Technical Interviews
            </p>
            <h1 className="mt-4 text-4xl font-semibold tracking-tight text-white sm:text-5xl">
              Live 1:1 interviews with consent-gated AI assistance.
            </h1>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-300">
              Built as a modular, security-first platform separating real-time peer
              collaboration, strict backend authorization, and isolated AI workflows.
            </p>

            <div className="mt-10 grid gap-4 sm:grid-cols-3">
              {PILLARS.map((pillar) => (
                <article
                  key={pillar.title}
                  className="rounded-xl border border-slate-800/90 bg-slate-900/50 p-4"
                >
                  <h2 className="text-sm font-semibold text-white">{pillar.title}</h2>
                  <p className="mt-2 text-xs leading-relaxed text-slate-400">
                    {pillar.description}
                  </p>
                </article>
              ))}
            </div>
          </section>

          <aside className="lg:col-span-5">
            <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 shadow-xl shadow-slate-950/50">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-white">System Connection Status</h2>
                <StatusBadge tone={statusView.tone} label={statusView.badge} />
              </div>

              <p className="mt-3 text-sm text-slate-300">{statusView.summary}</p>

              <dl className="mt-6 space-y-3 border-t border-slate-800 pt-5 text-sm">
                <div className="flex items-center justify-between">
                  <dt className="text-slate-400">Gateway URL</dt>
                  <dd className="font-mono text-xs text-slate-200">{config.apiBaseUrl}</dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-slate-400">Express API</dt>
                  <dd className="font-medium text-slate-200">
                    {health.loading
                      ? 'Checking...'
                      : health.reachable
                        ? `Reachable (${health.httpStatus})`
                        : 'Unreachable'}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-slate-400">MongoDB</dt>
                  <dd className="font-medium capitalize text-slate-200">{dbState}</dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-slate-400">Environment</dt>
                  <dd className="font-mono text-xs text-slate-200">
                    {health.data?.environment || '—'}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="text-slate-400">Last Checked</dt>
                  <dd className="text-xs text-slate-300">{health.checkedAt || '—'}</dd>
                </div>
              </dl>

              <button
                type="button"
                onClick={checkHealth}
                disabled={health.loading}
                className="mt-6 w-full cursor-pointer rounded-lg bg-sky-500 px-4 py-2.5 text-sm font-medium text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {health.loading ? 'Checking status...' : 'Refresh health check'}
              </button>
            </div>
          </aside>
        </main>
      </div>
    </div>
  );
}
