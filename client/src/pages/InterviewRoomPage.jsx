import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { refreshSessionOnce } from '../api/client.js';
import {
  endInterviewRequest,
  getRoomMessagesRequest,
  getRoomRequest,
} from '../api/rooms.js';
import {
  downloadAuthorizedFile,
  listRoomFilesRequest,
  uploadSharedFileRequest,
} from '../api/files.js';
import {
  getConsentRequest,
  getTranscriptRequest,
} from '../api/transcription.js';
import { createRoomSocket } from '../socket/socketClient.js';
import { buildInviteUrl } from '../utils/inviteCode.js';
import { formatBytes } from '../utils/formatBytes.js';
import { useLocalMedia } from '../hooks/useLocalMedia.js';
import { useWebRTC } from '../hooks/useWebRTC.js';
import { useAudioTranscription } from '../hooks/useAudioTranscription.js';
import { StatusBadge } from '../components/StatusBadge.jsx';
import { VideoTile } from '../components/VideoTile.jsx';
import { PreJoinLobby } from '../components/PreJoinLobby.jsx';
import { FilesAndPrepPanel } from '../components/FilesAndPrepPanel.jsx';
import { AiCopilotPanel } from '../components/AiCopilotPanel.jsx';
import { ConsentAndTranscriptPanel } from '../components/ConsentAndTranscriptPanel.jsx';

const ROOM_STATUS_BADGE = {
  waiting: { tone: 'checking', label: 'Waiting' },
  active: { tone: 'ok', label: 'Active' },
  completed: { tone: 'degraded', label: 'Completed' },
};

const SOCKET_STATUS_BADGE = {
  connecting: { tone: 'checking', label: 'Connecting' },
  connected: { tone: 'ok', label: 'Live' },
  reconnecting: { tone: 'degraded', label: 'Reconnecting' },
  disconnected: { tone: 'offline', label: 'Disconnected' },
};

const WEBRTC_STATUS_BADGE = {
  idle: { tone: 'checking', label: 'Call Idle' },
  connecting: { tone: 'checking', label: 'Call Connecting' },
  connected: { tone: 'ok', label: 'Call Connected' },
  reconnecting: { tone: 'degraded', label: 'Call Reconnecting' },
  disconnected: { tone: 'offline', label: 'Call Disconnected' },
  failed: { tone: 'offline', label: 'Call Failed' },
};

function makeClientMessageId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatMessageTime(isoDate) {
  if (!isoDate) return '';
  return new Date(isoDate).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function InterviewRoomPage() {
  const { roomId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();

  const [room, setRoom] = useState(null);
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [socketInstance, setSocketInstance] = useState(null);
  const [socketState, setSocketState] = useState('connecting');
  const [onlineUserIds, setOnlineUserIds] = useState([]);
  const [initialMediaStates, setInitialMediaStates] = useState({});
  const [peerTyping, setPeerTyping] = useState(null);

  // Pre-join lobby gate: user previews camera/mic before entering the WebRTC call.
  const [hasEnteredRoom, setHasEnteredRoom] = useState(false);
  const [inCall, setInCall] = useState(false);

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState('');

  // Module 5 — Shared files, active resume & chat attachment state
  const [sharedFiles, setSharedFiles] = useState([]);
  const [activeResume, setActiveResume] = useState(null);
  const [questionSet, setQuestionSet] = useState(null);
  const [consent, setConsent] = useState(null);
  const [transcriptSegments, setTranscriptSegments] = useState([]);
  const [evaluations, setEvaluations] = useState([]);
  const [evalStatus, setEvalStatus] = useState(null);
  const [chatUploading, setChatUploading] = useState(false);
  const [chatUploadProgress, setChatUploadProgress] = useState(0);
  const [chatDragActive, setChatDragActive] = useState(false);

  const [copiedInvite, setCopiedInvite] = useState(false);
  const [ending, setEnding] = useState(false);
  const [endConfirmOpen, setEndConfirmOpen] = useState(false);
  const [actionError, setActionError] = useState('');

  const socketRef = useRef(null);
  const typingTimeoutRef = useRef(null);
  const isTypingRef = useRef(false);
  const messagesEndRef = useRef(null);
  const chatFileInputRef = useRef(null);

  const localMedia = useLocalMedia();
  const isCompleted = room?.status === 'completed';

  const webrtc = useWebRTC({
    socket: socketInstance,
    socketConnected: socketState === 'connected',
    roomId: room?.id,
    myRole: room?.myRole,
    inCall,
    isCompleted,
    cameraStream: localMedia.cameraStream,
    screenStream: localMedia.screenStream,
    screenSharing: localMedia.screenSharing,
    audioEnabled: localMedia.audioEnabled,
    videoEnabled: localMedia.videoEnabled,
    initialPeerMediaStates: initialMediaStates,
  });

  const mergeTranscriptSegment = useCallback((segment) => {
    if (!segment?.id) return;
    setTranscriptSegments((prev) => {
      if (prev.some((item) => item.id === segment.id)) return prev;
      return [...prev, segment].sort((a, b) => {
        if (a.startMs !== b.startMs) return a.startMs - b.startMs;
        return (a.sequence || 0) - (b.sequence || 0);
      });
    });
  }, []);

  const upsertEvaluation = useCallback((evaluation) => {
    if (!evaluation?.id) return;
    setEvaluations((prev) => {
      const idx = prev.findIndex((item) => item.id === evaluation.id);
      if (idx === -1) return [evaluation, ...prev];
      const next = [...prev];
      next[idx] = evaluation;
      return next;
    });
  }, []);

  const transcription = useAudioTranscription({
    roomId: room?.id,
    consent,
    cameraStream: localMedia.cameraStream,
    inCall,
    audioEnabled: localMedia.audioEnabled,
    isCompleted,
    onSegmentReceived: mergeTranscriptSegment,
  });

  const releaseCallResources = useCallback(() => {
    setInCall(false);
    webrtc.closePeerConnection();
    localMedia.stopAllMedia();
  }, [webrtc, localMedia]);

  const syncRoomAndHistory = useCallback(async () => {
    const [roomData, messagesData, filesData, consentData, transcriptData] =
      await Promise.all([
        getRoomRequest(roomId),
        getRoomMessagesRequest(roomId, 100),
        listRoomFilesRequest(roomId),
        getConsentRequest(roomId),
        getTranscriptRequest(roomId),
      ]);
    setRoom(roomData.room);
    setMessages(messagesData.messages || []);
    setSharedFiles(filesData.files || []);
    setActiveResume(filesData.activeResume || null);
    setConsent(consentData.consent || null);
    setTranscriptSegments(transcriptData.segments || []);
    if (roomData.room?.status === 'completed') {
      setHasEnteredRoom(true);
    }
  }, [roomId]);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    setLoadError('');

    syncRoomAndHistory()
      .catch((err) => {
        if (mounted) {
          setLoadError(
            err.normalized?.message || 'Unable to load this interview room.'
          );
        }
      })
      .finally(() => {
        if (mounted) {
          setLoading(false);
        }
      });

    return () => {
      mounted = false;
    };
  }, [syncRoomAndHistory]);

  // Establish and clean up the authenticated Socket.io connection for this room.
  useEffect(() => {
    if (!room?.id) return undefined;

    const socket = createRoomSocket();
    socketRef.current = socket;
    setSocketInstance(socket);

    const joinSocketRoom = () => {
      socket.emit('room:join', { roomId: room.id }, (response) => {
        if (response?.ok) {
          setOnlineUserIds(response.onlineUserIds || []);
          if (response.mediaStates) {
            setInitialMediaStates(response.mediaStates);
          }
          setRoom((prev) =>
            prev && response.roomStatus
              ? { ...prev, status: response.roomStatus }
              : prev
          );
        } else if (response?.error?.message) {
          setChatError(response.error.message);
        }
      });
    };

    const handleConnect = () => {
      setSocketState('connected');
      joinSocketRoom();
      // Resync history on reconnection to catch messages sent while offline.
      getRoomMessagesRequest(room.id, 100)
        .then((data) => setMessages(data.messages || []))
        .catch(() => {});
    };

    const handleDisconnect = () => {
      setSocketState('disconnected');
    };

    const handleReconnectAttempt = () => {
      setSocketState('reconnecting');
    };

    const handleConnectError = async (err) => {
      setSocketState('disconnected');
      if (err?.data?.code === 'TOKEN_EXPIRED') {
        try {
          await refreshSessionOnce();
          socket.connect();
        } catch {
          setChatError('Session expired. Please sign in again.');
        }
      }
    };

    const handlePresenceUpdate = (payload) => {
      if (payload?.roomId === room.id) {
        setOnlineUserIds(payload.onlineUserIds || []);
      }
    };

    const handleRoomUpdated = (payload) => {
      if (payload?.roomId === room.id) {
        setRoom((prev) =>
          prev
            ? {
                ...prev,
                status: payload.status ?? prev.status,
                participants: payload.participants ?? prev.participants,
                participantCount: payload.participantCount ?? prev.participantCount,
              }
            : prev
        );
      }
    };

    const handleRoomEnded = (payload) => {
      if (payload?.roomId === room.id) {
        setRoom((prev) =>
          prev
            ? {
                ...prev,
                status: 'completed',
                endedAt: payload.endedAt || new Date().toISOString(),
              }
            : prev
        );
        setPeerTyping(null);
        setInCall(false);
        setHasEnteredRoom(true);
        localMedia.stopAllMedia();
      }
    };

    const handleChatMessage = (message) => {
      if (message?.roomId !== room.id) return;
      setMessages((prev) => {
        if (prev.some((item) => item.id === message.id)) return prev;
        return [...prev, message];
      });
    };

    const handleTyping = (payload) => {
      if (payload?.roomId !== room.id || payload.userId === user?.id) return;
      setPeerTyping(payload.isTyping ? payload : null);
    };

    const handleFileShared = (payload) => {
      if (payload?.roomId !== room.id || !payload.file) return;
      setSharedFiles((prev) =>
        prev.some((f) => f.id === payload.file.id) ? prev : [payload.file, ...prev]
      );
    };

    const handleResumeUpdated = (payload) => {
      if (payload?.roomId !== room.id) return;
      setActiveResume(payload.activeResume || null);
      setRoom((prev) =>
        prev
          ? { ...prev, activeResumeFileId: payload.activeResume?.id || null }
          : prev
      );
    };

    const handleFileDeleted = (payload) => {
      if (payload?.roomId !== room.id || !payload.fileId) return;
      if (payload.purpose === 'resume') {
        setActiveResume((prev) => (prev?.id === payload.fileId ? null : prev));
        setRoom((prev) =>
          prev && prev.activeResumeFileId === payload.fileId
            ? { ...prev, activeResumeFileId: null }
            : prev
        );
      } else {
        setSharedFiles((prev) => prev.filter((f) => f.id !== payload.fileId));
      }
      setMessages((prev) =>
        prev.map((msg) => (msg.fileId === payload.fileId ? { ...msg, file: null } : msg))
      );
    };

    const handlePreparationUpdated = (payload) => {
      if (payload?.roomId !== room.id || !payload.preparation) return;
      setRoom((prev) => (prev ? { ...prev, preparation: payload.preparation } : prev));
    };

    const handleAiPermissionUpdated = (payload) => {
      if (payload?.roomId !== room.id || !payload.aiQuestionPermission) return;
      setRoom((prev) =>
        prev ? { ...prev, aiQuestionPermission: payload.aiQuestionPermission } : prev
      );
    };

    const handleQuestionsReady = (payload) => {
      if (payload?.roomId !== room.id || !payload.questionSet) return;
      setQuestionSet(payload.questionSet);
    };

    const handleQuestionsStatus = (payload) => {
      if (payload?.roomId !== room.id) return;
      setQuestionSet((prev) =>
        payload.questionSet
          ? payload.questionSet
          : prev
            ? {
                ...prev,
                status: payload.status,
                errorCode: payload.errorCode || null,
                errorMessage: payload.errorMessage || null,
              }
            : null
      );
    };

    const handleQuestionsStale = (payload) => {
      if (payload?.roomId !== room.id) return;
      setQuestionSet((prev) => (prev ? { ...prev, isStale: true } : prev));
    };

    const handleConsentUpdated = (payload) => {
      if (payload?.roomId !== room.id || !payload.consent) return;
      setConsent(payload.consent);
    };

    const handleTranscriptSegment = (payload) => {
      if (payload?.roomId !== room.id || !payload.segment) return;
      mergeTranscriptSegment(payload.segment);
    };

    const handleTranscriptDeleted = (payload) => {
      if (payload?.roomId !== room.id) return;
      setTranscriptSegments([]);
    };

    const handleEvaluationStatus = (payload) => {
      if (payload?.roomId !== room.id) return;
      setEvalStatus(payload.status || null);
    };

    const handleEvaluationReady = (payload) => {
      if (payload?.roomId !== room.id || !payload.evaluation) return;
      setEvalStatus(null);
      upsertEvaluation(payload.evaluation);
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.io.on('reconnect_attempt', handleReconnectAttempt);
    socket.on('connect_error', handleConnectError);
    socket.on('presence:update', handlePresenceUpdate);
    socket.on('room:updated', handleRoomUpdated);
    socket.on('room:ended', handleRoomEnded);
    socket.on('chat:message', handleChatMessage);
    socket.on('chat:typing', handleTyping);
    socket.on('file:shared', handleFileShared);
    socket.on('file:resume-updated', handleResumeUpdated);
    socket.on('file:deleted', handleFileDeleted);
    socket.on('room:preparation-updated', handlePreparationUpdated);
    socket.on('ai:permission-updated', handleAiPermissionUpdated);
    socket.on('ai:questions-ready', handleQuestionsReady);
    socket.on('ai:questions-status', handleQuestionsStatus);
    socket.on('ai:questions-stale', handleQuestionsStale);
    socket.on('consent:updated', handleConsentUpdated);
    socket.on('transcript:segment', handleTranscriptSegment);
    socket.on('transcript:deleted', handleTranscriptDeleted);
    socket.on('ai:evaluation-status', handleEvaluationStatus);
    socket.on('ai:evaluation-ready', handleEvaluationReady);

    setSocketState('connecting');
    socket.connect();

    return () => {
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      socket.emit('room:leave', { roomId: room.id });
      socket.off('connect', handleConnect);
      socket.off('disconnect', handleDisconnect);
      socket.io.off('reconnect_attempt', handleReconnectAttempt);
      socket.off('connect_error', handleConnectError);
      socket.off('presence:update', handlePresenceUpdate);
      socket.off('room:updated', handleRoomUpdated);
      socket.off('room:ended', handleRoomEnded);
      socket.off('chat:message', handleChatMessage);
      socket.off('chat:typing', handleTyping);
      socket.off('file:shared', handleFileShared);
      socket.off('file:resume-updated', handleResumeUpdated);
      socket.off('file:deleted', handleFileDeleted);
      socket.off('room:preparation-updated', handlePreparationUpdated);
      socket.off('ai:permission-updated', handleAiPermissionUpdated);
      socket.off('ai:questions-ready', handleQuestionsReady);
      socket.off('ai:questions-status', handleQuestionsStatus);
      socket.off('ai:questions-stale', handleQuestionsStale);
      socket.off('consent:updated', handleConsentUpdated);
      socket.off('transcript:segment', handleTranscriptSegment);
      socket.off('transcript:deleted', handleTranscriptDeleted);
      socket.off('ai:evaluation-status', handleEvaluationStatus);
      socket.off('ai:evaluation-ready', handleEvaluationReady);
      socket.disconnect();
      socketRef.current = null;
      setSocketInstance(null);
    };
    // Intentionally omit `localMedia` so toggling tracks never tears down the room socket.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room?.id, user?.id]);

  // Keep chat pinned to the newest message.
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, peerTyping]);

  const participantsByRole = useMemo(() => {
    const list = room?.participants || [];
    return {
      interviewer: list.find((p) => p.role === 'interviewer') || null,
      candidate: list.find((p) => p.role === 'candidate') || null,
    };
  }, [room?.participants]);

  const onlineSet = useMemo(() => new Set(onlineUserIds), [onlineUserIds]);

  const emitTyping = (isTyping) => {
    const socket = socketRef.current;
    if (!socket || !socket.connected || !room || isCompleted) return;
    if (isTypingRef.current === isTyping) return;
    isTypingRef.current = isTyping;
    socket.emit('chat:typing', { roomId: room.id, isTyping });
  };

  const handleDraftChange = (event) => {
    setDraft(event.target.value);
    if (!event.target.value.trim()) {
      emitTyping(false);
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      return;
    }

    emitTyping(true);
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      emitTyping(false);
    }, 1500);
  };

  const handleSendMessage = (event) => {
    event.preventDefault();
    setChatError('');

    const content = draft.trim();
    if (!content) return;

    const socket = socketRef.current;
    if (!socket || !socket.connected) {
      setChatError('Disconnected from chat. Waiting to reconnect...');
      return;
    }

    setSending(true);
    emitTyping(false);
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);

    socket.emit(
      'chat:send',
      {
        roomId: room.id,
        content,
        clientMessageId: makeClientMessageId(),
      },
      (response) => {
        setSending(false);
        if (response?.ok) {
          setDraft('');
        } else {
          setChatError(response?.error?.message || 'Failed to send message.');
        }
      }
    );
  };

  const handleJoinCall = async () => {
    if (!localMedia.cameraStream) {
      await localMedia.acquireMedia({ audio: true, video: true });
    }
    setHasEnteredRoom(true);
    setInCall(true);
  };

  const handleJoinChatOnly = () => {
    localMedia.stopAllMedia();
    setHasEnteredRoom(true);
    setInCall(false);
  };

  const handleToggleScreenShare = async () => {
    if (localMedia.screenSharing) {
      localMedia.stopScreenShare();
    } else {
      await localMedia.startScreenShare();
    }
  };

  const handleLeaveRoom = () => {
    releaseCallResources();
    navigate('/dashboard');
  };

  const handleCopyInvite = async () => {
    if (!room?.inviteCode) return;
    try {
      await navigator.clipboard.writeText(buildInviteUrl(room.inviteCode));
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2000);
    } catch {
      window.prompt('Copy invitation link:', buildInviteUrl(room.inviteCode));
    }
  };

  const handleEndInterview = async () => {
    setEnding(true);
    setActionError('');
    try {
      const data = await endInterviewRequest(room.id);
      setRoom(data.room);
      releaseCallResources();
      setEndConfirmOpen(false);
    } catch (err) {
      setActionError(err.normalized?.message || 'Failed to end interview.');
    } finally {
      setEnding(false);
    }
  };

  const mergeUploadedFileAndMessage = (file, message) => {
    if (file) {
      setSharedFiles((prev) => (prev.some((f) => f.id === file.id) ? prev : [file, ...prev]));
    }
    if (message) {
      setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]));
    }
  };

  const handleChatFileUpload = async (file) => {
    if (!file || isCompleted || !room) return;
    setChatError('');
    setChatUploading(true);
    setChatUploadProgress(0);
    try {
      const data = await uploadSharedFileRequest(room.id, file, setChatUploadProgress);
      mergeUploadedFileAndMessage(data.file, data.message);
    } catch (err) {
      setChatError(err.normalized?.message || 'File upload failed.');
    } finally {
      setChatUploading(false);
      setChatUploadProgress(0);
      if (chatFileInputRef.current) chatFileInputRef.current.value = '';
    }
  };

  const handleChatDrop = (event) => {
    event.preventDefault();
    setChatDragActive(false);
    if (isCompleted) return;
    const [dropped] = Array.from(event.dataTransfer?.files || []);
    if (dropped) {
      handleChatFileUpload(dropped);
    }
  };

  const handleMessageFileDownload = async (fileMeta) => {
    if (!fileMeta) return;
    setChatError('');
    try {
      await downloadAuthorizedFile(room.id, fileMeta.id, fileMeta.originalName);
    } catch (err) {
      setChatError(err.normalized?.message || 'Failed to download file.');
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center px-6">
        <div className="flex items-center gap-3 text-sm text-slate-300">
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-sky-400" />
          Loading interview room...
        </div>
      </div>
    );
  }

  if (loadError || !room) {
    return (
      <div className="flex min-h-screen items-center justify-center px-6">
        <div className="w-full max-w-md rounded-2xl border border-rose-500/30 bg-slate-900/80 p-8 text-center">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-rose-400">
            Room Unavailable
          </p>
          <h1 className="mt-2 text-xl font-semibold text-white">Access Denied or Not Found</h1>
          <p className="mt-3 text-sm text-slate-300">{loadError || 'Room could not be loaded.'}</p>
          <Link
            to="/dashboard"
            className="mt-6 inline-block rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-sky-400"
          >
            Back to dashboard
          </Link>
        </div>
      </div>
    );
  }

  const roomBadge = ROOM_STATUS_BADGE[room.status] || ROOM_STATUS_BADGE.waiting;
  const socketBadge = SOCKET_STATUS_BADGE[socketState] || SOCKET_STATUS_BADGE.disconnected;
  const webrtcBadge =
    WEBRTC_STATUS_BADGE[webrtc.connectionState] || WEBRTC_STATUS_BADGE.idle;
  const isInterviewer = room.myRole === 'interviewer';

  const getParticipantMediaProps = (participant) => {
    if (!participant) {
      return {
        stream: null,
        isLocal: false,
        isOnline: false,
        audioEnabled: false,
        videoEnabled: false,
        screenSharing: false,
      };
    }

    const isSelf = participant.userId === user?.id;
    if (isSelf) {
      return {
        stream: inCall ? localMedia.activeVideoStream : null,
        isLocal: true,
        isOnline: onlineSet.has(participant.userId),
        audioEnabled: localMedia.audioEnabled,
        videoEnabled: localMedia.videoEnabled,
        screenSharing: localMedia.screenSharing,
      };
    }

    const remoteState = webrtc.peerMediaStates[participant.userId];
    return {
      stream: inCall ? webrtc.remoteStream : null,
      isLocal: false,
      isOnline: onlineSet.has(participant.userId),
      audioEnabled: remoteState?.audioEnabled ?? true,
      videoEnabled: remoteState?.videoEnabled ?? true,
      screenSharing: remoteState?.screenSharing ?? false,
    };
  };

  const interviewerMedia = getParticipantMediaProps(participantsByRole.interviewer);
  const candidateMedia = getParticipantMediaProps(participantsByRole.candidate);

  return (
    <div className="min-h-screen px-4 py-5 sm:px-6 sm:py-6">
      <div className="mx-auto flex max-w-7xl flex-col gap-5">
        {/* Room Header */}
        <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/80 px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="truncate text-lg font-semibold text-white">{room.title}</h1>
              <StatusBadge tone={roomBadge.tone} label={roomBadge.label} />
              <StatusBadge tone={socketBadge.tone} label={socketBadge.label} />
              {inCall ? <StatusBadge tone={webrtcBadge.tone} label={webrtcBadge.label} /> : null}
              {consent?.overallState === 'active' && !isCompleted ? (
                <StatusBadge
                  tone={transcription.captureStatus === 'active' ? 'offline' : 'degraded'}
                  label={
                    transcription.captureStatus === 'active'
                      ? 'Transcribing Live'
                      : 'STT Paused'
                  }
                />
              ) : null}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Target role: <span className="text-slate-200">{room.jobRole}</span> · Your role:{' '}
              <span className="capitalize text-sky-300">{room.myRole}</span>
              {isInterviewer && room.inviteCode ? (
                <>
                  {' '}
                  · Invite: <span className="font-mono text-slate-200">{room.inviteCode}</span>
                </>
              ) : null}
              {inCall ? (
                <>
                  {' '}
                  · ICE:{' '}
                  <span className="text-slate-300">
                    {webrtc.hasTurn ? 'STUN + TURN' : 'STUN only (local/direct)'}
                  </span>
                </>
              ) : null}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isCompleted ? (
              <Link
                to={`/rooms/${room.id}/report`}
                className="rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-2 text-xs font-medium text-sky-200 transition hover:bg-sky-500/25"
              >
                {isInterviewer ? 'Performance report' : 'Feedback report'}
              </Link>
            ) : null}

            {isInterviewer && !isCompleted && room.inviteCode ? (
              <button
                type="button"
                onClick={handleCopyInvite}
                className="cursor-pointer rounded-lg border border-slate-700 bg-slate-950/60 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-sky-400/60 hover:text-white"
              >
                {copiedInvite ? 'Invite link copied!' : 'Copy invite link'}
              </button>
            ) : null}

            <button
              type="button"
              onClick={handleLeaveRoom}
              className="cursor-pointer rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
            >
              Leave room
            </button>

            {isInterviewer && !isCompleted ? (
              <button
                type="button"
                onClick={() => setEndConfirmOpen(true)}
                className="cursor-pointer rounded-lg bg-rose-500 px-3 py-2 text-xs font-semibold text-white transition hover:bg-rose-400"
              >
                End interview
              </button>
            ) : null}
          </div>
        </header>

        {actionError ? (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-sm text-rose-200">
            {actionError}
          </div>
        ) : null}

        {isCompleted ? (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
            This interview has been completed. Media streams are stopped, and chat is read-only.
          </div>
        ) : null}

        <div className="grid gap-5 lg:grid-cols-12">
          {/* Left: Pre-Join Lobby OR Live Video Grid + Controls + AI Copilot Placeholder */}
          <div className="flex flex-col gap-5 lg:col-span-8">
            {!hasEnteredRoom && !isCompleted ? (
              <PreJoinLobby
                room={room}
                user={user}
                localMedia={localMedia}
                onJoinCall={handleJoinCall}
                onJoinChatOnly={handleJoinChatOnly}
              />
            ) : (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <VideoTile
                    fallbackTitle="Waiting for interviewer"
                    roleLabel="Interviewer"
                    participant={participantsByRole.interviewer}
                    {...interviewerMedia}
                  />
                  <VideoTile
                    fallbackTitle="Waiting for candidate to join"
                    roleLabel="Candidate"
                    participant={participantsByRole.candidate}
                    {...candidateMedia}
                  />
                </div>

                {/* Media & Call Controls */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/70 px-4 py-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    {!isCompleted && !inCall ? (
                      <button
                        type="button"
                        onClick={handleJoinCall}
                        className="cursor-pointer rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
                      >
                        Start audio/video
                      </button>
                    ) : null}

                    {inCall ? (
                      <>
                        <button
                          type="button"
                          onClick={localMedia.toggleAudio}
                          disabled={!localMedia.hasAudioTrack}
                          className={`cursor-pointer rounded-lg border px-3.5 py-2 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                            localMedia.audioEnabled
                              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                              : 'border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                          }`}
                        >
                          {localMedia.audioEnabled ? 'Mute mic' : 'Unmute mic'}
                        </button>

                        <button
                          type="button"
                          onClick={localMedia.toggleVideo}
                          disabled={!localMedia.hasVideoTrack}
                          className={`cursor-pointer rounded-lg border px-3.5 py-2 text-xs font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
                            localMedia.videoEnabled
                              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                              : 'border-slate-700 bg-slate-950 text-slate-300 hover:border-slate-500'
                          }`}
                        >
                          {localMedia.videoEnabled ? 'Turn camera off' : 'Turn camera on'}
                        </button>

                        <button
                          type="button"
                          onClick={handleToggleScreenShare}
                          className={`cursor-pointer rounded-lg border px-3.5 py-2 text-xs font-medium transition ${
                            localMedia.screenSharing
                              ? 'border-sky-400/50 bg-sky-500/20 text-sky-200 hover:bg-sky-500/30'
                              : 'border-slate-700 bg-slate-950 text-slate-200 hover:border-sky-400/50'
                          }`}
                        >
                          {localMedia.screenSharing ? 'Stop sharing' : 'Share screen'}
                        </button>

                        {(webrtc.connectionState === 'failed' ||
                          webrtc.connectionState === 'disconnected' ||
                          webrtc.connectionState === 'reconnecting') &&
                        !isCompleted ? (
                          <button
                            type="button"
                            onClick={webrtc.reconnectCall}
                            className="cursor-pointer rounded-lg border border-amber-400/40 bg-amber-500/15 px-3.5 py-2 text-xs font-medium text-amber-200 transition hover:bg-amber-500/25"
                          >
                            Reconnect call
                          </button>
                        ) : null}
                      </>
                    ) : null}
                  </div>

                  <span className="text-[11px] text-slate-500">
                    Files (Module 5) · AI Consent &amp; STT (Module 8)
                  </span>
                </div>

                {localMedia.mediaError || webrtc.webrtcError ? (
                  <div
                    role="alert"
                    className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200"
                  >
                    {localMedia.mediaError || webrtc.webrtcError}
                  </div>
                ) : null}
              </>
            )}

            {/* Module 5 — Resume, Prep Context & Shared Files */}
            <FilesAndPrepPanel
              room={room}
              user={user}
              files={sharedFiles}
              activeResume={activeResume}
              isCompleted={isCompleted}
              onFileUploaded={mergeUploadedFileAndMessage}
              onResumeUpdated={(resume) => {
                setActiveResume(resume);
                setRoom((prev) =>
                  prev ? { ...prev, activeResumeFileId: resume?.id || null } : prev
                );
              }}
              onFileDeleted={(fileId, purpose) => {
                if (purpose === 'resume') {
                  setActiveResume((prev) => (prev?.id === fileId ? null : prev));
                } else {
                  setSharedFiles((prev) => prev.filter((f) => f.id !== fileId));
                }
                setMessages((prev) =>
                  prev.map((m) => (m.fileId === fileId ? { ...m, file: null } : m))
                );
              }}
              onPreparationUpdated={(preparation) => {
                setRoom((prev) => (prev ? { ...prev, preparation } : prev));
              }}
            />

            {/* Module 8 — Dual Consent & Live Speech-to-Text Transcript */}
            <ConsentAndTranscriptPanel
              room={room}
              user={user}
              consent={consent}
              segments={transcriptSegments}
              captureStatus={transcription.captureStatus}
              captureError={transcription.captureError}
              isCompleted={isCompleted}
              onConsentChange={setConsent}
              onTranscriptCleared={() => setTranscriptSegments([])}
            />

            {/* Modules 7 & 9 — Role-Aware AI Copilot (Interviewer) / Permission Card (Candidate) */}
            <AiCopilotPanel
              room={room}
              isCompleted={isCompleted}
              questionSet={questionSet}
              onQuestionSetChange={setQuestionSet}
              onPermissionChange={(aiQuestionPermission) => {
                setRoom((prev) => (prev ? { ...prev, aiQuestionPermission } : prev));
              }}
              consent={consent}
              transcriptSegments={transcriptSegments}
              evaluations={evaluations}
              evalStatus={evalStatus}
              onEvaluationsChange={setEvaluations}
              onEvaluationUpsert={upsertEvaluation}
            />
          </div>

          {/* Right: Real-Time Chat Panel (works before, during, and after the call) */}
          <aside
            onDragOver={(e) => {
              e.preventDefault();
              if (!isCompleted) setChatDragActive(true);
            }}
            onDragLeave={() => setChatDragActive(false)}
            onDrop={handleChatDrop}
            className={`relative flex h-[540px] flex-col rounded-2xl border bg-slate-900/80 transition lg:col-span-4 lg:h-[680px] ${
              chatDragActive ? 'border-sky-400 ring-2 ring-sky-500/30' : 'border-slate-800'
            }`}
          >
            {chatDragActive ? (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-slate-950/80 text-sm font-medium text-sky-300">
                Drop file to share in chat
              </div>
            ) : null}

            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div>
                <h2 className="text-sm font-semibold text-white">Room Chat</h2>
                <p className="text-[11px] text-slate-400">
                  {room.participantCount}/2 participants · Drag files to share
                </p>
              </div>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
              {messages.length === 0 ? (
                <div className="flex h-full items-center justify-center text-center text-xs text-slate-500">
                  No messages yet. Start the conversation below.
                </div>
              ) : (
                messages.map((msg) => {
                  const isMine = msg.senderId === user?.id;
                  const isFileMsg = msg.messageType === 'file';
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                    >
                      <div className="mb-1 flex items-center gap-2 text-[11px] text-slate-400">
                        <span className="font-medium text-slate-300">
                          {isMine ? 'You' : msg.senderName}
                        </span>
                        <span className="capitalize text-slate-500">{msg.senderRole}</span>
                        <span>{formatMessageTime(msg.createdAt)}</span>
                      </div>

                      {isFileMsg ? (
                        <div className="w-[88%] rounded-xl border border-slate-700/80 bg-slate-950/80 p-3 text-xs">
                          {msg.file ? (
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <p className="truncate font-medium text-white">
                                  {msg.file.originalName}
                                </p>
                                <p className="mt-0.5 text-[11px] text-slate-400">
                                  {formatBytes(msg.file.sizeBytes)} · Shared file
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleMessageFileDownload(msg.file)}
                                className="shrink-0 cursor-pointer rounded-md bg-sky-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 transition hover:bg-sky-400"
                              >
                                Download
                              </button>
                            </div>
                          ) : (
                            <p className="italic text-slate-500">
                              {msg.content} (file removed)
                            </p>
                          )}
                        </div>
                      ) : (
                        <div
                          className={`max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm ${
                            isMine
                              ? 'bg-sky-500 text-slate-950'
                              : 'border border-slate-700/80 bg-slate-950/70 text-slate-100'
                          }`}
                        >
                          {msg.content}
                        </div>
                      )}
                    </div>
                  );
                })
              )}

              {peerTyping ? (
                <p className="text-xs italic text-sky-300">
                  {peerTyping.userName} is typing...
                </p>
              ) : null}

              <div ref={messagesEndRef} />
            </div>

            <form onSubmit={handleSendMessage} className="border-t border-slate-800 p-3.5">
              {chatError ? <p className="mb-2 text-xs text-rose-300">{chatError}</p> : null}
              {chatUploading ? (
                <div className="mb-2">
                  <div className="mb-1 flex justify-between text-[11px] text-sky-300">
                    <span>Uploading attachment...</span>
                    <span>{chatUploadProgress}%</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full bg-sky-400 transition-all"
                      style={{ width: `${chatUploadProgress}%` }}
                    />
                  </div>
                </div>
              ) : null}
              <div className="flex gap-2">
                <input
                  ref={chatFileInputRef}
                  type="file"
                  accept=".pdf,.docx,.txt,.png,.jpg,.jpeg"
                  className="hidden"
                  onChange={(e) => handleChatFileUpload(e.target.files?.[0])}
                />
                <button
                  type="button"
                  title="Attach file (PDF, DOCX, TXT, PNG, JPEG)"
                  onClick={() => chatFileInputRef.current?.click()}
                  disabled={isCompleted || chatUploading}
                  className="cursor-pointer rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-slate-300 transition hover:border-sky-400/60 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
                >
                  +
                </button>
                <input
                  type="text"
                  value={draft}
                  onChange={handleDraftChange}
                  disabled={isCompleted || socketState !== 'connected'}
                  maxLength={2000}
                  placeholder={
                    isCompleted
                      ? 'Interview ended'
                      : socketState === 'connected'
                        ? 'Type a message...'
                        : 'Waiting for connection...'
                  }
                  className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-white placeholder-slate-500 outline-none transition focus:border-sky-400 disabled:cursor-not-allowed disabled:opacity-60"
                />
                <button
                  type="submit"
                  disabled={
                    isCompleted ||
                    socketState !== 'connected' ||
                    sending ||
                    !draft.trim()
                  }
                  className="cursor-pointer rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Send
                </button>
              </div>
            </form>
          </aside>
        </div>
      </div>

      {/* End Interview Confirmation Modal */}
      {endConfirmOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 px-4 backdrop-blur-sm">
          <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
            <h2 className="text-lg font-semibold text-white">End this interview?</h2>
            <p className="mt-2 text-sm text-slate-400">
              This ends the call for both participants, stops cameras and microphones, and makes
              chat read-only.
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEndConfirmOpen(false)}
                disabled={ending}
                className="cursor-pointer rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleEndInterview}
                disabled={ending}
                className="cursor-pointer rounded-lg bg-rose-500 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-400 disabled:opacity-60"
              >
                {ending ? 'Ending...' : 'Confirm end'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
