import { useCallback, useEffect, useRef, useState } from 'react';
import { uploadAudioChunkRequest } from '../api/transcription.js';

const CHUNK_DURATION_MS = 5000;
const MAX_QUEUE_SIZE = 4;
const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
];

function selectAudioMimeType() {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const mime of PREFERRED_MIME_TYPES) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

function extensionForMime(mime) {
  if ((mime || '').includes('ogg')) return '.ogg';
  if ((mime || '').includes('mp4')) return '.mp4';
  return '.webm';
}

function makeChunkId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `chk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Captures short (~5s) independently decodable local-microphone audio chunks
 * strictly when BOTH participants hold active consent.
 *
 * Key design choices:
 * - Reuses ONLY the caller's own local microphone track (never remote or screen audio).
 * - Creates a fresh MediaRecorder per chunk (stop/restart cycle) so EVERY uploaded
 *   WebM/Ogg chunk contains its own container header and is independently decodable
 *   by Groq Whisper.
 * - Immediately stops capture and aborts pending uploads on mute, consent revocation,
 *   interview end, or unmount without interfering with the WebRTC MediaStreamTrack.
 */
export function useAudioTranscription({
  roomId,
  consent,
  cameraStream,
  inCall,
  audioEnabled,
  isCompleted,
  onSegmentReceived,
}) {
  const [captureStatus, setCaptureStatus] = useState('waiting'); // waiting | active | paused | stopped | failed
  const [captureError, setCaptureError] = useState('');
  const [pendingChunks, setPendingChunks] = useState(0);

  const recorderRef = useRef(null);
  const stopTimerRef = useRef(null);
  const sequenceRef = useRef(0);
  const queueRef = useRef([]);
  const uploadingRef = useRef(false);
  const uploadAbortRef = useRef(null);
  const activeFlagRef = useRef(false);
  const sessionIdRef = useRef(null);
  const onSegmentRef = useRef(onSegmentReceived);

  useEffect(() => {
    onSegmentRef.current = onSegmentReceived;
  }, [onSegmentReceived]);

  const clearCycle = useCallback(() => {
    activeFlagRef.current = false;
    if (stopTimerRef.current) {
      clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    if (recorderRef.current) {
      try {
        if (recorderRef.current.state !== 'inactive') {
          recorderRef.current.stop();
        }
      } catch {
        // Ignore already-stopped recorder.
      }
      recorderRef.current = null;
    }
  }, []);

  const abortAndDrainQueue = useCallback(() => {
    queueRef.current = [];
    setPendingChunks(0);
    if (uploadAbortRef.current) {
      try {
        uploadAbortRef.current.abort();
      } catch {
        // Ignore already-aborted controller.
      }
      uploadAbortRef.current = null;
    }
  }, []);

  const drainQueue = useCallback(async () => {
    if (uploadingRef.current || !roomId) return;
    uploadingRef.current = true;

    try {
      while (queueRef.current.length > 0 && activeFlagRef.current) {
        const item = queueRef.current.shift();
        setPendingChunks(queueRef.current.length);

        const controller = new AbortController();
        uploadAbortRef.current = controller;

        let attempt = 0;
        let done = false;
        while (attempt <= 1 && !done && activeFlagRef.current) {
          try {
            const data = await uploadAudioChunkRequest(roomId, item, controller.signal);
            if (data?.segment && data.segment.status !== 'silence' && !data.discarded) {
              onSegmentRef.current?.(data.segment);
            }
            if (data?.segment?.status === 'failed') {
              setCaptureError(
                data.segment.errorMessage || 'Transcription provider failed for a segment.'
              );
            } else {
              setCaptureError('');
            }
            done = true;
          } catch (err) {
            if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') {
              done = true;
              break;
            }
            const status = err?.normalized?.status;
            // Do not retry non-transient consent/auth rejections.
            if (status === 403 || status === 401 || status === 409) {
              clearCycle();
              setCaptureStatus('stopped');
              setCaptureError(err.normalized?.message || 'Transcription stopped by server.');
              done = true;
              break;
            }
            attempt += 1;
            if (attempt > 1) {
              setCaptureError(
                err?.normalized?.message || 'Temporary delay uploading audio chunk.'
              );
            }
          }
        }
      }
    } finally {
      uploadAbortRef.current = null;
      uploadingRef.current = false;
    }
  }, [roomId, clearCycle]);

  useEffect(() => {
    const overallState = consent?.overallState || 'pending';
    const sessionId = consent?.activeSessionId || null;

    if (isCompleted || overallState === 'revoked' || overallState === 'denied') {
      clearCycle();
      abortAndDrainQueue();
      sessionIdRef.current = null;
      setCaptureStatus('stopped');
      return undefined;
    }

    if (overallState !== 'active' || !sessionId) {
      clearCycle();
      abortAndDrainQueue();
      sessionIdRef.current = null;
      setCaptureStatus('waiting');
      return undefined;
    }

    if (!inCall || !audioEnabled) {
      clearCycle();
      setCaptureStatus('paused');
      return undefined;
    }

    const audioTrack = cameraStream?.getAudioTracks?.()[0];
    if (!audioTrack || audioTrack.readyState !== 'live') {
      clearCycle();
      setCaptureStatus('paused');
      return undefined;
    }

    if (typeof MediaRecorder === 'undefined') {
      setCaptureStatus('failed');
      setCaptureError('This browser does not support MediaRecorder audio capture.');
      return undefined;
    }

    // Wrap ONLY the local microphone track in a dedicated MediaStream (never remote or screen audio).
    const micOnlyStream = new MediaStream([audioTrack]);
    const mimeType = selectAudioMimeType();
    const ext = extensionForMime(mimeType);

    if (sessionIdRef.current !== sessionId) {
      sessionIdRef.current = sessionId;
      sequenceRef.current = 0;
    }

    activeFlagRef.current = true;
    setCaptureStatus('active');
    setCaptureError('');

    const recordNextChunk = () => {
      if (!activeFlagRef.current || audioTrack.readyState !== 'live') return;

      const chunkStartMs = Date.now();
      const chunks = [];
      let recorder;

      try {
        recorder = mimeType
          ? new MediaRecorder(micOnlyStream, { mimeType })
          : new MediaRecorder(micOnlyStream);
      } catch (err) {
        setCaptureStatus('failed');
        setCaptureError(err?.message || 'Unable to start microphone chunk capture.');
        return;
      }

      recorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunks.push(event.data);
        }
      };

      recorder.onstop = () => {
        if (!activeFlagRef.current) return;

        const chunkEndMs = Date.now();
        const durationMs = Math.max(100, chunkEndMs - chunkStartMs);
        const blobType = mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: blobType });

        if (blob.size > 0) {
          // Bounded buffer with backpressure: drop oldest chunk if network stalls.
          if (queueRef.current.length >= MAX_QUEUE_SIZE) {
            queueRef.current.shift();
            setCaptureError('Transcription backlog detected; skipping oldest buffered chunk.');
          }

          const seq = sequenceRef.current;
          sequenceRef.current += 1;

          queueRef.current.push({
            blob,
            filename: `chunk-${seq}${ext}`,
            chunkId: makeChunkId(),
            sessionId,
            sequence: seq,
            startMs: chunkStartMs,
            endMs: chunkEndMs,
            durationMs,
          });
          setPendingChunks(queueRef.current.length);
          drainQueue();
        }

        if (activeFlagRef.current) {
          recordNextChunk();
        }
      };

      recorder.start();
      stopTimerRef.current = setTimeout(() => {
        if (recorder.state !== 'inactive') {
          try {
            recorder.stop();
          } catch {
            // Ignore race on unmount.
          }
        }
      }, CHUNK_DURATION_MS);
    };

    recordNextChunk();

    return () => {
      clearCycle();
    };
  }, [
    roomId,
    consent?.overallState,
    consent?.activeSessionId,
    cameraStream,
    inCall,
    audioEnabled,
    isCompleted,
    clearCycle,
    abortAndDrainQueue,
    drainQueue,
  ]);

  useEffect(() => {
    return () => {
      clearCycle();
      abortAndDrainQueue();
    };
  }, [clearCycle, abortAndDrainQueue]);

  return {
    captureStatus,
    captureError,
    pendingChunks,
  };
}
