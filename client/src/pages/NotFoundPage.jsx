import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <div className="flex min-h-screen items-center justify-center px-6">
      <div className="max-w-md rounded-2xl border border-slate-800 bg-slate-900/70 p-8 text-center">
        <p className="font-mono text-xs text-sky-400">404</p>
        <h1 className="mt-2 text-2xl font-semibold text-white">Page not found</h1>
        <p className="mt-2 text-sm text-slate-400">
          The route you requested does not exist in this build.
        </p>
        <Link
          to="/"
          className="mt-6 inline-block rounded-lg bg-sky-500 px-4 py-2 text-sm font-medium text-slate-950 transition hover:bg-sky-400"
        >
          Back to home
        </Link>
      </div>
    </div>
  );
}
