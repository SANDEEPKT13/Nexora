import { useEffect, useRef } from 'react';
import { StatusBadge } from './StatusBadge.jsx';

/**
 * Renders a participant video tile with avatar fallback and live media badges.
 * Security/UX invariant: local video is ALWAYS muted to prevent audio feedback.
 */
export function VideoTile({
  stream,
  participant,
  fallbackTitle,
  roleLabel,
  isLocal = false,
  isOnline = false,
  audioEnabled = true,
  videoEnabled = true,
  screenSharing = false,
}) {
  const videoRef = useRef(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== (stream || null)) {
      el.srcObject = stream || null;
    }
  }, [stream]);

  const hasLiveVideoTrack = Boolean(
    stream && stream.getVideoTracks().some((track) => track.readyState === 'live')
  );
  const showVideo = hasLiveVideoTrack && (screenSharing || videoEnabled);
  const shouldMirror = isLocal && !screenSharing;

  return (
    <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/90">
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={isLocal}
        className={`h-full w-full ${
          screenSharing ? 'object-contain bg-slate-950' : 'object-cover'
        } ${shouldMirror ? '-scale-x-100' : ''} ${showVideo ? 'opacity-100' : 'opacity-0'}`}
      />

      {!showVideo ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center p-5">
          <div className="flex h-16 w-16 items-center justify-center rounded-full border border-slate-700 bg-slate-950 text-xl font-semibold text-sky-300">
            {participant?.name ? participant.name.charAt(0).toUpperCase() : '?'}
          </div>
          <p className="mt-3 text-sm font-semibold text-white">
            {participant?.name || fallbackTitle}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            {participant ? (videoEnabled ? 'Waiting for video stream' : 'Camera is off') : 'Not joined yet'}
          </p>
        </div>
      ) : null}

      {/* Top badges */}
      <div className="pointer-events-none absolute top-3 left-3 flex flex-wrap items-center gap-2">
        <span className="rounded-full border border-slate-700/80 bg-slate-950/80 px-2.5 py-0.5 text-[11px] font-medium text-slate-200 backdrop-blur-sm">
          {roleLabel}
          {isLocal ? ' (You)' : ''}
        </span>
        {screenSharing ? (
          <span className="rounded-full border border-sky-400/40 bg-sky-500/20 px-2.5 py-0.5 text-[11px] font-medium text-sky-200 backdrop-blur-sm">
            Sharing screen
          </span>
        ) : null}
      </div>

      <div className="pointer-events-none absolute top-3 right-3">
        {participant ? (
          <StatusBadge
            tone={isOnline ? 'ok' : 'offline'}
            label={isOnline ? 'Online' : 'Offline'}
          />
        ) : (
          <StatusBadge tone="checking" label="Waiting" />
        )}
      </div>

      {/* Bottom name & mic/cam indicators */}
      {participant ? (
        <div className="pointer-events-none absolute right-3 bottom-3 left-3 flex items-center justify-between gap-2">
          <span className="truncate rounded-md bg-slate-950/75 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-sm">
            {participant.name}
          </span>
          <div className="flex items-center gap-1.5">
            <span
              className={`rounded-md px-2 py-1 text-[11px] font-medium backdrop-blur-sm ${
                audioEnabled
                  ? 'bg-emerald-500/20 text-emerald-200'
                  : 'bg-rose-500/25 text-rose-200'
              }`}
            >
              {audioEnabled ? 'Mic On' : 'Muted'}
            </span>
            <span
              className={`rounded-md px-2 py-1 text-[11px] font-medium backdrop-blur-sm ${
                videoEnabled || screenSharing
                  ? 'bg-emerald-500/20 text-emerald-200'
                  : 'bg-slate-900/90 text-slate-300'
              }`}
            >
              {screenSharing ? 'Screen' : videoEnabled ? 'Cam On' : 'Cam Off'}
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
