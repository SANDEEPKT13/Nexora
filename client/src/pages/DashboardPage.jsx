import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { config } from '../config/env.js';
import { fetchMeRequest } from '../api/auth.js';
import { StatusBadge } from '../components/StatusBadge.jsx';

export function DashboardPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const [loggingOut, setLoggingOut] = useState(false);
  const [verifiedAt, setVerifiedAt] = useState(null);
  const [verifyError, setVerifyError] = useState('');
  const [verifying, setVerifying] = useState(false);

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } finally {
      setLoggingOut(false);
    }
  };

  // Exercises GET /api/auth/me through the Axios Bearer + auto-refresh interceptor.
  const handleVerifySession = async () => {
    setVerifying(true);
    setVerifyError('');
    try {
      await fetchMeRequest();
      setVerifiedAt(new Date().toLocaleTimeString());
    } catch (err) {
      setVerifyError(err.normalized?.message || 'Session verification failed.');
    } finally {
      setVerifying(false);
    }
  };

  const memberSince = user?.createdAt
    ? new Date(user.createdAt).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
    : '—';

  return (
    <div className="min-h-screen px-6 py-10 sm:py-14">
      <div className="mx-auto max-w-4xl">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800/80 pb-6">
          <Link to="/" className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-500/15 text-sm font-bold text-sky-300 ring-1 ring-sky-400/30">
              N
            </div>
            <span className="text-lg font-semibold tracking-tight text-white">
              {config.appName} <span className="font-normal text-slate-400">2.0</span>
            </span>
          </Link>

          <div className="flex items-center gap-3">
            <StatusBadge tone="ok" label="Authenticated" />
            <button
              type="button"
              onClick={handleLogout}
              disabled={loggingOut}
              className="cursor-pointer rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
            >
              {loggingOut ? 'Signing out...' : 'Log out'}
            </button>
          </div>
        </header>

        <main className="mt-10 grid gap-6 md:grid-cols-12">
          <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 md:col-span-7">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-sky-400">
              Module 2 · Authenticated Workspace
            </p>
            <h1 className="mt-3 text-2xl font-semibold text-white">
              Hello, {user?.name || 'there'}
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              Your access token is held in memory only and refreshed automatically via a
              rotating HTTP-only cookie. Accounts carry no permanent role — interviewer and
              candidate roles will be assigned per interview room in Module 3.
            </p>

            <dl className="mt-6 space-y-3 border-t border-slate-800 pt-5 text-sm">
              <div className="flex items-center justify-between gap-4">
                <dt className="text-slate-400">User ID</dt>
                <dd className="truncate font-mono text-xs text-slate-200">{user?.id}</dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-slate-400">Email</dt>
                <dd className="text-slate-200">{user?.email}</dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="text-slate-400">Member since</dt>
                <dd className="text-slate-200">{memberSince}</dd>
              </div>
            </dl>
          </section>

          <aside className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6 md:col-span-5">
            <h2 className="text-sm font-semibold text-white">Session Verification</h2>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              Calls the protected <code className="text-sky-300">GET /api/auth/me</code>{' '}
              endpoint using your in-memory access token.
            </p>

            {verifyError ? (
              <div className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {verifyError}
              </div>
            ) : null}

            {verifiedAt ? (
              <div className="mt-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                Verified with backend at {verifiedAt}.
              </div>
            ) : null}

            <button
              type="button"
              onClick={handleVerifySession}
              disabled={verifying}
              className="mt-5 w-full cursor-pointer rounded-lg bg-sky-500 px-4 py-2.5 text-sm font-medium text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {verifying ? 'Verifying...' : 'Verify active session'}
            </button>

            <div className="mt-6 border-t border-slate-800 pt-4 text-xs text-slate-400">
              Next up: private 1:1 interview rooms, Socket.io signaling, and real-time chat
              in <span className="text-slate-200">Module 3</span>.
            </div>
          </aside>
        </main>
      </div>
    </div>
  );
}
