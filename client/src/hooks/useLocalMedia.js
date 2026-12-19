import { useCallback, useEffect, useRef, useState } from 'react';

function mapMediaError(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Camera or microphone permission was denied. Allow access in your browser settings or join with chat only.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No camera or microphone was detected on this device. You can still join with chat only.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Your camera or microphone is already in use by another application.';
  }
  if (name === 'OverconstrainedError') {
    return 'Requested media settings are not supported by your device.';
  }
  return err?.message || 'Unable to access camera or microphone.';
}

/**
 * Manages local camera, microphone, and screen-share tracks cleanly.
 *
 * Invariants:
 * - Prevents duplicate MediaStreams by stopping prior tracks before replacing.
 * - Keeps camera track separate from screen-share track so stopping screen share
 *   immediately restores the camera via RTCRtpSender.replaceTrack().
 */
export function useLocalMedia() {
  const [cameraStream, setCameraStream] = useState(null);
  const [screenStream, setScreenStream] = useState(null);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [videoEnabled, setVideoEnabled] = useState(false);
  const [screenSharing, setScreenSharing] = useState(false);
  const [mediaError, setMediaError] = useState('');
  const [acquiring, setAcquiring] = useState(false);
  const [permissionState, setPermissionState] = useState('idle'); // idle | granted | partial | denied | unavailable

  const cameraStreamRef = useRef(null);
  const screenStreamRef = useRef(null);

  const stopTracks = (stream) => {
    if (!stream) return;
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // Ignore already-stopped tracks.
      }
    });
  };

  const stopScreenShare = useCallback(() => {
    const activeScreen = screenStreamRef.current;
    if (activeScreen) {
      stopTracks(activeScreen);
      screenStreamRef.current = null;
    }
    setScreenStream(null);
    setScreenSharing(false);
  }, []);

  const stopAllMedia = useCallback(() => {
    stopScreenShare();
    const activeCam = cameraStreamRef.current;
    if (activeCam) {
      stopTracks(activeCam);
      cameraStreamRef.current = null;
    }
    setCameraStream(null);
    setAudioEnabled(false);
    setVideoEnabled(false);
    setPermissionState('idle');
  }, [stopScreenShare]);

  const acquireMedia = useCallback(async ({ audio = true, video = true } = {}) => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setPermissionState('unavailable');
      setMediaError(
        'Media devices are unavailable in this browser context. Use localhost or HTTPS.'
      );
      return null;
    }

    setAcquiring(true);
    setMediaError('');

    // Prevent duplicate streams if re-requesting devices.
    if (cameraStreamRef.current) {
      stopTracks(cameraStreamRef.current);
      cameraStreamRef.current = null;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audio
          ? {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            }
          : false,
        video: video
          ? {
              width: { ideal: 1280 },
              height: { ideal: 720 },
              facingMode: 'user',
            }
          : false,
      });

      cameraStreamRef.current = stream;
      setCameraStream(stream);
      setAudioEnabled(stream.getAudioTracks().some((t) => t.enabled));
      setVideoEnabled(stream.getVideoTracks().some((t) => t.enabled));
      setPermissionState('granted');
      return stream;
    } catch (err) {
      // Fallback: if camera is missing/blocked, try audio-only gracefully.
      if (audio && video && (err?.name === 'NotFoundError' || err?.name === 'OverconstrainedError')) {
        try {
          const audioOnly = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true },
            video: false,
          });
          cameraStreamRef.current = audioOnly;
          setCameraStream(audioOnly);
          setAudioEnabled(true);
          setVideoEnabled(false);
          setPermissionState('partial');
          setMediaError('No camera found — continuing with microphone only.');
          return audioOnly;
        } catch (audioErr) {
          setPermissionState(audioErr?.name === 'NotAllowedError' ? 'denied' : 'unavailable');
          setMediaError(mapMediaError(audioErr));
          return null;
        }
      }

      setPermissionState(err?.name === 'NotAllowedError' ? 'denied' : 'unavailable');
      setMediaError(mapMediaError(err));
      return null;
    } finally {
      setAcquiring(false);
    }
  }, []);

  const toggleAudio = useCallback(() => {
    const stream = cameraStreamRef.current;
    if (!stream) return false;
    const tracks = stream.getAudioTracks();
    if (tracks.length === 0) return false;

    const nextEnabled = !tracks[0].enabled;
    tracks.forEach((track) => {
      track.enabled = nextEnabled;
    });
    setAudioEnabled(nextEnabled);
    return nextEnabled;
  }, []);

  const toggleVideo = useCallback(() => {
    const stream = cameraStreamRef.current;
    if (!stream) return false;
    const tracks = stream.getVideoTracks();
    if (tracks.length === 0) return false;

    const nextEnabled = !tracks[0].enabled;
    tracks.forEach((track) => {
      track.enabled = nextEnabled;
    });
    setVideoEnabled(nextEnabled);
    return nextEnabled;
  }, []);

  const startScreenShare = useCallback(async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setMediaError('Screen sharing is not supported in this browser.');
      return null;
    }

    setMediaError('');
    try {
      // Stop any existing share before opening a new one.
      stopScreenShare();

      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30 } },
        audio: false,
      });
      const [screenTrack] = displayStream.getVideoTracks();
      if (!screenTrack) {
        stopTracks(displayStream);
        return null;
      }

      // Restore camera automatically when user clicks browser's native "Stop sharing".
      screenTrack.addEventListener(
        'ended',
        () => {
          stopScreenShare();
        },
        { once: true }
      );

      screenStreamRef.current = displayStream;
      setScreenStream(displayStream);
      setScreenSharing(true);
      return displayStream;
    } catch (err) {
      // User dismissing the browser screen picker is not an error state worth scaring them with.
      if (err?.name !== 'NotAllowedError' && err?.name !== 'AbortError') {
        setMediaError(err?.message || 'Unable to start screen sharing.');
      }
      return null;
    }
  }, [stopScreenShare]);

  // Guaranteed cleanup on unmount so camera/mic indicator lights turn off immediately.
  useEffect(() => {
    return () => {
      stopAllMedia();
    };
  }, [stopAllMedia]);

  const hasAudioTrack = Boolean(cameraStream?.getAudioTracks().length);
  const hasVideoTrack = Boolean(cameraStream?.getVideoTracks().length);
  const activeVideoStream = screenSharing && screenStream ? screenStream : cameraStream;

  return {
    cameraStream,
    screenStream,
    activeVideoStream,
    audioEnabled,
    videoEnabled,
    screenSharing,
    hasAudioTrack,
    hasVideoTrack,
    mediaError,
    acquiring,
    permissionState,
    acquireMedia,
    toggleAudio,
    toggleVideo,
    startScreenShare,
    stopScreenShare,
    stopAllMedia,
  };
}
