import { useCallback, useEffect, useRef, useState } from 'react';
import { getIceServersRequest } from '../api/rooms.js';

const DEFAULT_FALLBACK_ICE = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
];

/**
 * Manages a 1:1 native RTCPeerConnection over the existing Socket.io connection.
 *
 * Key WebRTC correctness invariants:
 * - Implements the MDN Perfect Negotiation pattern to resolve offer collisions:
 *   `candidate` is polite (rolls back on glare), `interviewer` is impolite.
 * - Queues incoming ICE candidates until `remoteDescription` is applied.
 * - Uses `sender.replaceTrack()` for seamless screen-share <-> camera switching.
 * - Triggers ICE restart on failed/stalled connections.
 * - Prevents duplicate RTCPeerConnection instances and releases all resources on exit.
 */
export function useWebRTC({
  socket,
  socketConnected,
  roomId,
  myRole,
  inCall,
  isCompleted,
  cameraStream,
  screenStream,
  screenSharing,
  audioEnabled,
  videoEnabled,
  initialPeerMediaStates,
}) {
  const [connectionState, setConnectionState] = useState('idle'); // idle | connecting | connected | reconnecting | disconnected | failed
  const [remoteStream, setRemoteStream] = useState(null);
  const [hasTurn, setHasTurn] = useState(false);
  const [webrtcError, setWebrtcError] = useState('');
  const [peerMediaStates, setPeerMediaStates] = useState({});

  const pcRef = useRef(null);
  const iceServersRef = useRef(DEFAULT_FALLBACK_ICE);
  const pendingCandidatesRef = useRef([]);
  const makingOfferRef = useRef(false);
  const ignoreOfferRef = useRef(false);
  const isSettingRemoteAnswerPendingRef = useRef(false);
  const disconnectTimerRef = useRef(null);
  const iceRestartAttemptsRef = useRef(0);
  const videoSenderRef = useRef(null);
  const audioSenderRef = useRef(null);

  // Deterministic role tie-breaker for offer collisions (Perfect Negotiation).
  const isPolite = myRole === 'candidate';

  // Seed initial peer media states supplied by room:join ack.
  useEffect(() => {
    if (initialPeerMediaStates && typeof initialPeerMediaStates === 'object') {
      setPeerMediaStates((prev) => ({ ...initialPeerMediaStates, ...prev }));
    }
  }, [initialPeerMediaStates]);

  const clearDisconnectTimer = () => {
    if (disconnectTimerRef.current) {
      clearTimeout(disconnectTimerRef.current);
      disconnectTimerRef.current = null;
    }
  };

  const closePeerConnection = useCallback(() => {
    clearDisconnectTimer();
    pendingCandidatesRef.current = [];
    makingOfferRef.current = false;
    ignoreOfferRef.current = false;
    isSettingRemoteAnswerPendingRef.current = false;
    videoSenderRef.current = null;
    audioSenderRef.current = null;

    if (pcRef.current) {
      const pc = pcRef.current;
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onnegotiationneeded = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // Ignore already-closed connections.
      }
      pcRef.current = null;
    }

    setRemoteStream(null);
  }, []);

  const fetchIceServers = useCallback(async () => {
    if (!roomId) return DEFAULT_FALLBACK_ICE;
    try {
      const data = await getIceServersRequest(roomId);
      setHasTurn(Boolean(data?.hasTurn));
      if (Array.isArray(data?.iceServers) && data.iceServers.length > 0) {
        iceServersRef.current = data.iceServers;
        return data.iceServers;
      }
    } catch {
      // Fall back to public STUN if the ICE endpoint is transiently unavailable.
      setHasTurn(false);
    }
    return DEFAULT_FALLBACK_ICE;
  }, [roomId]);

  const syncLocalTracksToPeerConnection = useCallback(
    (pc) => {
      const audioTrack = cameraStream?.getAudioTracks()[0] || null;
      const desiredVideoTrack =
        (screenSharing && screenStream?.getVideoTracks()[0]) ||
        cameraStream?.getVideoTracks()[0] ||
        null;

      if (audioTrack) {
        if (audioSenderRef.current) {
          audioSenderRef.current.replaceTrack(audioTrack).catch(() => {});
        } else {
          audioSenderRef.current = pc.addTrack(audioTrack, cameraStream);
        }
      }

      if (desiredVideoTrack) {
        const ownerStream =
          screenSharing && screenStream?.getVideoTracks()[0] ? screenStream : cameraStream;
        if (videoSenderRef.current) {
          videoSenderRef.current.replaceTrack(desiredVideoTrack).catch(() => {});
        } else if (ownerStream) {
          videoSenderRef.current = pc.addTrack(desiredVideoTrack, ownerStream);
        }
      } else if (videoSenderRef.current) {
        videoSenderRef.current.replaceTrack(null).catch(() => {});
      }
    },
    [cameraStream, screenStream, screenSharing]
  );

  const flushPendingCandidates = async (pc) => {
    if (!pc.remoteDescription) return;
    while (pendingCandidatesRef.current.length > 0) {
      const candidate = pendingCandidatesRef.current.shift();
      try {
        await pc.addIceCandidate(candidate);
      } catch {
        // Ignore stale candidates from superseded negotiations.
      }
    }
  };

  const sendOffer = useCallback(
    async (pc, { iceRestart = false } = {}) => {
      if (!socket?.connected || !roomId || pc.signalingState === 'closed') return;
      try {
        makingOfferRef.current = true;
        const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
        if (pc.signalingState === 'closed') return;
        await pc.setLocalDescription(offer);

        socket.emit('webrtc:offer', {
          roomId,
          sdp: {
            type: pc.localDescription.type,
            sdp: pc.localDescription.sdp,
          },
        });
      } catch (err) {
        setWebrtcError(err?.message || 'Failed to negotiate peer connection.');
      } finally {
        makingOfferRef.current = false;
      }
    },
    [socket, roomId]
  );

  const ensurePeerConnection = useCallback(() => {
    if (pcRef.current && pcRef.current.signalingState !== 'closed') {
      return pcRef.current;
    }

    const pc = new RTCPeerConnection({
      iceServers: iceServersRef.current,
    });
    pcRef.current = pc;

    const inboundStream = new MediaStream();

    pc.ontrack = (event) => {
      if (event.streams?.[0]) {
        setRemoteStream(event.streams[0]);
      } else if (event.track) {
        inboundStream.addTrack(event.track);
        setRemoteStream(new MediaStream(inboundStream.getTracks()));
      }
    };

    pc.onicecandidate = (event) => {
      if (!event.candidate || !socket?.connected || !roomId) return;
      socket.emit('webrtc:ice-candidate', {
        roomId,
        candidate: {
          candidate: event.candidate.candidate,
          sdpMid: event.candidate.sdpMid,
          sdpMLineIndex: event.candidate.sdpMLineIndex,
          usernameFragment: event.candidate.usernameFragment,
        },
      });
    };

    pc.onnegotiationneeded = () => {
      // Only initiate automatically once ready; polite candidate avoids unnecessary double offers
      // if peer is not yet connected.
      if (!socket?.connected || isCompleted) return;
      if (!isPolite && pc.signalingState === 'stable') {
        sendOffer(pc);
      }
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      clearDisconnectTimer();

      if (state === 'connected') {
        iceRestartAttemptsRef.current = 0;
        setConnectionState('connected');
        setWebrtcError('');
        return;
      }

      if (state === 'connecting' || state === 'new') {
        setConnectionState('connecting');
        return;
      }

      if (state === 'disconnected') {
        setConnectionState('reconnecting');
        // Allow brief network blips to recover before forcing ICE restart.
        disconnectTimerRef.current = setTimeout(() => {
          if (pcRef.current === pc && pc.connectionState === 'disconnected' && !isPolite) {
            if (iceRestartAttemptsRef.current < 3) {
              iceRestartAttemptsRef.current += 1;
              sendOffer(pc, { iceRestart: true });
            } else {
              setConnectionState('failed');
            }
          }
        }, 4000);
        return;
      }

      if (state === 'failed') {
        if (!isPolite && iceRestartAttemptsRef.current < 3) {
          iceRestartAttemptsRef.current += 1;
          setConnectionState('reconnecting');
          sendOffer(pc, { iceRestart: true });
        } else {
          setConnectionState('failed');
          setWebrtcError(
            hasTurn
              ? 'Peer connection failed. Try reconnecting.'
              : 'Direct peer connection failed. Cross-network calls may require a TURN server.'
          );
        }
        return;
      }

      if (state === 'closed') {
        setConnectionState('disconnected');
      }
    };

    syncLocalTracksToPeerConnection(pc);
    return pc;
  }, [socket, roomId, isCompleted, isPolite, sendOffer, syncLocalTracksToPeerConnection, hasTurn]);

  // Swap video track seamlessly when screen sharing starts/stops (no full renegotiation).
  useEffect(() => {
    const pc = pcRef.current;
    if (!pc || pc.signalingState === 'closed') return;
    syncLocalTracksToPeerConnection(pc);
  }, [cameraStream, screenStream, screenSharing, syncLocalTracksToPeerConnection]);

  // Broadcast mic/camera/screen-share status changes to peer.
  useEffect(() => {
    if (!socket?.connected || !socketConnected || !roomId || !inCall || isCompleted) return;
    socket.emit('media:state', {
      roomId,
      audioEnabled,
      videoEnabled,
      screenSharing,
    });
  }, [socket, socketConnected, roomId, inCall, isCompleted, audioEnabled, videoEnabled, screenSharing]);

  // Main signaling lifecycle tied to `inCall` and active Socket.io connection.
  useEffect(() => {
    if (!socket || !socketConnected || !roomId || !inCall || isCompleted) {
      closePeerConnection();
      setConnectionState(isCompleted ? 'disconnected' : 'idle');
      return undefined;
    }

    let cancelled = false;

    const handlePeerReady = async () => {
      if (cancelled) return;
      const pc = ensurePeerConnection();
      setConnectionState('connecting');
      // Impolite peer (interviewer) drives initial offer to keep signaling deterministic.
      if (!isPolite) {
        await sendOffer(pc, { iceRestart: true });
      }
    };

    const handleOffer = async (payload) => {
      if (cancelled || payload?.roomId !== roomId || !payload?.sdp) return;
      const pc = ensurePeerConnection();

      try {
        const readyForOffer =
          !makingOfferRef.current &&
          (pc.signalingState === 'stable' || isSettingRemoteAnswerPendingRef.current);
        const offerCollision = !readyForOffer;

        ignoreOfferRef.current = !isPolite && offerCollision;
        if (ignoreOfferRef.current) {
          return;
        }

        if (offerCollision && isPolite) {
          await pc.setLocalDescription({ type: 'rollback' });
        }

        await pc.setRemoteDescription(payload.sdp);
        await flushPendingCandidates(pc);

        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);

        socket.emit('webrtc:answer', {
          roomId,
          sdp: {
            type: pc.localDescription.type,
            sdp: pc.localDescription.sdp,
          },
        });
      } catch (err) {
        setWebrtcError(err?.message || 'Failed to handle incoming offer.');
      }
    };

    const handleAnswer = async (payload) => {
      if (cancelled || payload?.roomId !== roomId || !payload?.sdp) return;
      const pc = pcRef.current;
      if (!pc || pc.signalingState === 'closed') return;

      try {
        isSettingRemoteAnswerPendingRef.current = true;
        await pc.setRemoteDescription(payload.sdp);
        await flushPendingCandidates(pc);
      } catch (err) {
        setWebrtcError(err?.message || 'Failed to apply remote answer.');
      } finally {
        isSettingRemoteAnswerPendingRef.current = false;
      }
    };

    const handleIceCandidate = async (payload) => {
      if (cancelled || payload?.roomId !== roomId || !payload?.candidate) return;
      const pc = ensurePeerConnection();

      // Buffer candidates that arrive before setRemoteDescription finishes.
      if (!pc.remoteDescription || !pc.remoteDescription.type) {
        pendingCandidatesRef.current.push(payload.candidate);
        return;
      }

      try {
        await pc.addIceCandidate(payload.candidate);
      } catch {
        if (!ignoreOfferRef.current) {
          // Non-fatal: individual unreachable candidates are expected during ICE gathering.
        }
      }
    };

    const handlePeerLeft = (payload) => {
      if (payload?.roomId !== roomId) return;
      closePeerConnection();
      setConnectionState('disconnected');
      if (payload.userId) {
        setPeerMediaStates((prev) => {
          const next = { ...prev };
          delete next[payload.userId];
          return next;
        });
      }
    };

    const handleMediaState = (payload) => {
      if (payload?.roomId !== roomId || !payload.userId) return;
      setPeerMediaStates((prev) => ({
        ...prev,
        [payload.userId]: {
          audioEnabled: Boolean(payload.audioEnabled),
          videoEnabled: Boolean(payload.videoEnabled),
          screenSharing: Boolean(payload.screenSharing),
        },
      }));
    };

    socket.on('webrtc:ready', handlePeerReady);
    socket.on('webrtc:offer', handleOffer);
    socket.on('webrtc:answer', handleAnswer);
    socket.on('webrtc:ice-candidate', handleIceCandidate);
    socket.on('webrtc:peer-left', handlePeerLeft);
    socket.on('media:state', handleMediaState);

    (async () => {
      await fetchIceServers();
      if (cancelled) return;
      ensurePeerConnection();
      setConnectionState('connecting');
      socket.emit('webrtc:ready', { roomId });
      socket.emit('media:state', {
        roomId,
        audioEnabled,
        videoEnabled,
        screenSharing,
      });
    })();

    return () => {
      cancelled = true;
      socket.off('webrtc:ready', handlePeerReady);
      socket.off('webrtc:offer', handleOffer);
      socket.off('webrtc:answer', handleAnswer);
      socket.off('webrtc:ice-candidate', handleIceCandidate);
      socket.off('webrtc:peer-left', handlePeerLeft);
      socket.off('media:state', handleMediaState);
      if (socket.connected) {
        socket.emit('webrtc:leave', { roomId });
      }
      closePeerConnection();
    };
    // Note: audioEnabled/videoEnabled/screenSharing updates are handled by the dedicated
    // media:state effect above so toggling mute never tears down the RTCPeerConnection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [socket, socketConnected, roomId, inCall, isCompleted, isPolite, fetchIceServers, ensurePeerConnection, closePeerConnection, sendOffer]);

  const reconnectCall = useCallback(async () => {
    if (!socket?.connected || !roomId || isCompleted) return;
    setWebrtcError('');
    iceRestartAttemptsRef.current = 0;
    await fetchIceServers();
    const pc = ensurePeerConnection();
    setConnectionState('reconnecting');
    await sendOffer(pc, { iceRestart: true });
    socket.emit('webrtc:ready', { roomId });
  }, [socket, roomId, isCompleted, fetchIceServers, ensurePeerConnection, sendOffer]);

  return {
    connectionState,
    remoteStream,
    peerMediaStates,
    hasTurn,
    webrtcError,
    reconnectCall,
    closePeerConnection,
  };
}
