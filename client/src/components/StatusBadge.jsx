const TONE_STYLES = {
  checking: 'bg-sky-500/15 text-sky-300 border-sky-400/30',
  ok: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/30',
  degraded: 'bg-amber-500/15 text-amber-300 border-amber-400/30',
  offline: 'bg-rose-500/15 text-rose-300 border-rose-400/30',
};

const DOT_STYLES = {
  checking: 'bg-sky-400 animate-pulse',
  ok: 'bg-emerald-400',
  degraded: 'bg-amber-400',
  offline: 'bg-rose-400',
};

export function StatusBadge({ tone = 'checking', label }) {
  return (
    <span
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium tracking-wide ${
        TONE_STYLES[tone] || TONE_STYLES.offline
      }`}
    >
      <span className={`h-2 w-2 rounded-full ${DOT_STYLES[tone] || DOT_STYLES.offline}`} />
      {label}
    </span>
  );
}
