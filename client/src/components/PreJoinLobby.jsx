import { VideoTile } from './VideoTile.jsx';

/**
 * Pre-join media preview & permission check shown before entering a live WebRTC call.
 * Allows joining with chat-only fallback when devices are absent or permissions denied.
 */
export function PreJoinLobby({
  room,
  user,
  localMedia,
  onJoinCall,
  onJoinChatOnly,
}) {
  const {
    cameraStream,
    audioEnabled,
    videoEnabled,
    hasAudioTrack,
    hasVideoTrack,
    mediaError,
    acquiring,
    permissionState,
    acquireMedia,
    toggleAudio,
    toggleVideo,
  } = localMedia;

  return (
    <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-sky-400">
            Pre-Join Check
          </p>
          <h2 className="mt-1 text-lg font-semibold text-white">
            Check your camera and microphone
          </h2>
        </div>
        <span className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-xs text-slate-300">
          Your role: <strong className="capitalize text-sky-300">{room.myRole}</strong>
        </span>
      </div>

      <div className="mt-5 grid gap-5 md:grid-cols-12 md:items-center">
        <div className="md:col-span-7">
          <VideoTile
            stream={cameraStream}
            participant={{ name: user?.name || 'You' }}
            fallbackTitle="Camera preview"
            roleLabel={room.myRole === 'interviewer' ? 'Interviewer' : 'Candidate'}
            isLocal
            isOnline
            audioEnabled={audioEnabled}
            videoEnabled={videoEnabled}
          />
        </div>

        <div className="flex flex-col gap-3 md:col-span-5">
          {mediaError ? (
            <div
              role="alert"
              className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-amber-200"
            >
              {mediaError}
            </div>
          ) : null}

          <div className="text-xs text-slate-400">
            Status:{' '}
            <span className="font-medium text-slate-200">
              {acquiring
                ? 'Requesting device permissions...'
                : permissionState === 'granted'
                  ? 'Camera & mic ready'
                  : permissionState === 'partial'
                    ? 'Microphone ready (no camera)'
                    : permissionState === 'denied'
                      ? 'Permission denied'
                      : permissionState === 'unavailable'
                        ? 'No media devices found'
                        : 'Permissions not requested yet'}
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            {!cameraStream ? (
              <button
                type="button"
                onClick={() => acquireMedia({ audio: true, video: true })}
                disabled={acquiring}
                className="cursor-pointer rounded-lg border border-sky-400/40 bg-sky-500/15 px-3.5 py-2 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-60"
              >
                {acquiring ? 'Checking...' : 'Enable camera & mic'}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={toggleAudio}
                  disabled={!hasAudioTrack}
                  className={`cursor-pointer rounded-lg border px-3.5 py-2 text-xs font-medium transition disabled:opacity-40 ${
                    audioEnabled
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                      : 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                  }`}
                >
                  {audioEnabled ? 'Mute mic' : 'Unmute mic'}
                </button>
                <button
                  type="button"
                  onClick={toggleVideo}
                  disabled={!hasVideoTrack}
                  className={`cursor-pointer rounded-lg border px-3.5 py-2 text-xs font-medium transition disabled:opacity-40 ${
                    videoEnabled
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                      : 'border-slate-700 bg-slate-950 text-slate-300'
                  }`}
                >
                  {videoEnabled ? 'Stop camera' : 'Start camera'}
                </button>
              </>
            )}
          </div>

          <div className="mt-2 flex flex-col gap-2">
            <button
              type="button"
              onClick={onJoinCall}
              disabled={acquiring}
              className="w-full cursor-pointer rounded-lg bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-60"
            >
              Join audio/video call
            </button>
            <button
              type="button"
              onClick={onJoinChatOnly}
              disabled={acquiring}
              className="w-full cursor-pointer rounded-lg border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 transition hover:border-slate-500 hover:text-white"
            >
              Continue with chat only
            </button>
          </div>
          <p className="text-[11px] leading-relaxed text-slate-500">
            Audio &amp; video flow peer-to-peer via WebRTC. No recording or AI transcription is
            enabled in Module 4.
          </p>
        </div>
      </div>
    </section>
  );
}
