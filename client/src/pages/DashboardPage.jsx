import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { config } from '../config/env.js';
import {
  createRoomRequest,
  joinRoomRequest,
  listRoomsRequest,
} from '../api/rooms.js';
import { buildInviteUrl, extractInviteCode } from '../utils/inviteCode.js';
import { StatusBadge } from '../components/StatusBadge.jsx';

const ROOM_STATUS_BADGE = {
  waiting: { tone: 'checking', label: 'Waiting' },
  active: { tone: 'ok', label: 'Active' },
  completed: { tone: 'degraded', label: 'Completed' },
};

const REPORT_BADGE_STYLE = {
  draft: 'border-amber-500/35 bg-amber-500/10 text-amber-200',
  approved: 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200',
  published: 'border-emerald-400/50 bg-emerald-500/20 text-emerald-100',
  generating: 'border-sky-500/35 bg-sky-500/10 text-sky-200',
  failed: 'border-rose-500/35 bg-rose-500/10 text-rose-200',
};

export function DashboardPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const [loggingOut, setLoggingOut] = useState(false);

  // Room list state
  const [rooms, setRooms] = useState([]);
  const [roomsLoading, setRoomsLoading] = useState(true);
  const [roomsError, setRoomsError] = useState('');

  // Create Interview form state
  const [title, setTitle] = useState('');
  const [jobRole, setJobRole] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [createdRoom, setCreatedRoom] = useState(null);

  // Join Interview form state
  const [inviteInput, setInviteInput] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState('');

  // Copy feedback
  const [copiedRoomId, setCopiedRoomId] = useState(null);

  const loadRooms = useCallback(async () => {
    setRoomsLoading(true);
    setRoomsError('');
    try {
      const data = await listRoomsRequest();
      setRooms(data.rooms || []);
    } catch (err) {
      setRoomsError(err.normalized?.message || 'Unable to load interviews.');
    } finally {
      setRoomsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRooms();
  }, [loadRooms]);

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      navigate('/login', { replace: true });
    } finally {
      setLoggingOut(false);
    }
  };

  const handleCopyInvite = async (room) => {
    if (!room?.inviteCode) return;
    try {
      await navigator.clipboard.writeText(buildInviteUrl(room.inviteCode));
      setCopiedRoomId(room.id);
      setTimeout(() => {
        setCopiedRoomId((prev) => (prev === room.id ? null : prev));
      }, 2000);
    } catch {
      // Clipboard API may be unavailable on non-HTTPS origins other than localhost.
      window.prompt('Copy invitation link:', buildInviteUrl(room.inviteCode));
    }
  };

  const handleCreateRoom = async (event) => {
    event.preventDefault();
    setCreateError('');
    setCreatedRoom(null);

    if (title.trim().length < 3) {
      setCreateError('Interview title must be at least 3 characters.');
      return;
    }
    if (jobRole.trim().length < 2) {
      setCreateError('Target job role must be at least 2 characters.');
      return;
    }

    setCreating(true);
    try {
      const data = await createRoomRequest({
        title: title.trim(),
        jobRole: jobRole.trim(),
      });
      setCreatedRoom(data.room);
      setTitle('');
      setJobRole('');
      setRooms((prev) => [data.room, ...prev]);
    } catch (err) {
      setCreateError(
        err.normalized?.details?.[0]?.message ||
          err.normalized?.message ||
          'Failed to create interview room.'
      );
    } finally {
      setCreating(false);
    }
  };

  const handleJoinRoom = async (event) => {
    event.preventDefault();
    setJoinError('');

    const code = extractInviteCode(inviteInput);
    if (!code) {
      setJoinError('Enter an invitation code or paste an invitation link.');
      return;
    }

    setJoining(true);
    try {
      const data = await joinRoomRequest(code);
      navigate(`/rooms/${data.room.id}`);
    } catch (err) {
      setJoinError(err.normalized?.message || 'Could not join interview room.');
    } finally {
      setJoining(false);
    }
  };

  return (
    <div className="min-h-screen px-6 py-8 sm:py-12">
      <div className="mx-auto max-w-6xl">
        <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800/80 pb-6">
          <Link to="/" className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-500/15 text-sm font-bold text-sky-300 ring-1 ring-sky-400/30">
              N
            </div>
            <div>
              <span className="text-lg font-semibold tracking-tight text-white">
                {config.appName} <span className="font-normal text-slate-400">2.0</span>
              </span>
              <p className="text-xs text-slate-400">{user?.email}</p>
            </div>
          </Link>

          <div className="flex items-center gap-3">
            <span className="hidden text-sm text-slate-300 sm:inline">{user?.name}</span>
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

        <section className="mt-8 grid gap-6 lg:grid-cols-2">
          {/* Create Interview */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-sky-400">
              Host as Interviewer
            </p>
            <h2 className="mt-2 text-xl font-semibold text-white">Create Interview</h2>
            <p className="mt-1 text-sm text-slate-400">
              Creates a private 1:1 room with a unique invitation link. You join as the
              interviewer for this session.
            </p>

            <form onSubmit={handleCreateRoom} className="mt-5 space-y-4" noValidate>
              {createError ? (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
                >
                  {createError}
                </div>
              ) : null}

              <div>
                <label htmlFor="room-title" className="block text-xs font-medium text-slate-300">
                  Interview Title
                </label>
                <input
                  id="room-title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Backend Engineering Round 1"
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-sky-400 focus:ring-2 focus:ring-sky-500/20"
                />
              </div>

              <div>
                <label htmlFor="room-role" className="block text-xs font-medium text-slate-300">
                  Target Job Role
                </label>
                <input
                  id="room-role"
                  type="text"
                  value={jobRole}
                  onChange={(e) => setJobRole(e.target.value)}
                  placeholder="Full-Stack Developer"
                  className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-sky-400 focus:ring-2 focus:ring-sky-500/20"
                />
              </div>

              <button
                type="submit"
                disabled={creating}
                className="w-full cursor-pointer rounded-lg bg-sky-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {creating ? 'Creating room...' : 'Create private room'}
              </button>
            </form>

            {createdRoom ? (
              <div className="mt-5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4">
                <p className="text-xs font-medium text-emerald-200">
                  Room created! Share this invite code with your candidate:
                </p>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <code className="rounded bg-slate-950/70 px-2.5 py-1 text-sm font-semibold tracking-wider text-white">
                    {createdRoom.inviteCode}
                  </code>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopyInvite(createdRoom)}
                      className="cursor-pointer rounded-lg border border-emerald-400/40 px-3 py-1.5 text-xs font-medium text-emerald-100 transition hover:bg-emerald-500/20"
                    >
                      {copiedRoomId === createdRoom.id ? 'Copied!' : 'Copy link'}
                    </button>
                    <Link
                      to={`/rooms/${createdRoom.id}`}
                      className="rounded-lg bg-emerald-400 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-emerald-300"
                    >
                      Enter room
                    </Link>
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          {/* Join Interview */}
          <div className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-emerald-400">
                Join as Candidate
              </p>
              <h2 className="mt-2 text-xl font-semibold text-white">Join Interview</h2>
              <p className="mt-1 text-sm text-slate-400">
                Paste the invitation code or full link shared by your interviewer. Each room
                allows strictly two participants.
              </p>

              <form onSubmit={handleJoinRoom} className="mt-5 space-y-4" noValidate>
                {joinError ? (
                  <div
                    role="alert"
                    className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200"
                  >
                    {joinError}
                  </div>
                ) : null}

                <div>
                  <label htmlFor="invite-input" className="block text-xs font-medium text-slate-300">
                    Invitation Code or Link
                  </label>
                  <input
                    id="invite-input"
                    type="text"
                    value={inviteInput}
                    onChange={(e) => setInviteInput(e.target.value)}
                    placeholder="NX-7K3M-9P2Q or full invite URL"
                    className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3.5 py-2.5 font-mono text-sm text-white placeholder-slate-500 outline-none transition focus:border-emerald-400 focus:ring-2 focus:ring-emerald-500/20"
                  />
                </div>

                <button
                  type="submit"
                  disabled={joining}
                  className="w-full cursor-pointer rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {joining ? 'Joining room...' : 'Join interview room'}
                </button>
              </form>
            </div>

            <div className="mt-6 rounded-xl border border-slate-800 bg-slate-950/50 p-4 text-xs leading-relaxed text-slate-400">
              <strong className="text-slate-200">Per-room roles:</strong> Your account is not
              locked to one role. You can host one interview as an interviewer and join another
              as a candidate.
            </div>
          </div>
        </section>

        {/* Previous & Active Interviews */}
        <section className="mt-8 rounded-2xl border border-slate-800 bg-slate-900/70 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-white">Your Interviews</h2>
              <p className="text-xs text-slate-400">
                Active, waiting, and completed sessions where you hold a membership.
              </p>
            </div>
            <button
              type="button"
              onClick={loadRooms}
              disabled={roomsLoading}
              className="cursor-pointer rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-slate-500 hover:text-white disabled:opacity-60"
            >
              {roomsLoading ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>

          {roomsError ? (
            <div className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
              {roomsError}
            </div>
          ) : null}

          {roomsLoading && rooms.length === 0 ? (
            <p className="mt-6 text-sm text-slate-400">Loading your interview rooms...</p>
          ) : rooms.length === 0 ? (
            <div className="mt-6 rounded-xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-400">
              No interviews yet. Create a room above or join with an invitation code.
            </div>
          ) : (
            <div className="mt-5 divide-y divide-slate-800/80">
              {rooms.map((room) => {
                const badge = ROOM_STATUS_BADGE[room.status] || ROOM_STATUS_BADGE.waiting;
                return (
                  <article
                    key={room.id}
                    className="flex flex-wrap items-center justify-between gap-4 py-4"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <h3 className="truncate text-sm font-semibold text-white">
                          {room.title}
                        </h3>
                        <StatusBadge tone={badge.tone} label={badge.label} />
                        <span className="rounded-full border border-slate-700 bg-slate-950 px-2.5 py-0.5 text-[11px] font-medium capitalize text-slate-300">
                          {room.myRole}
                        </span>
                        {room.reportStatus && room.reportStatus !== 'none' ? (
                          <span
                            className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium capitalize ${
                              REPORT_BADGE_STYLE[room.reportStatus] || 'border-slate-700 bg-slate-900 text-slate-300'
                            }`}
                          >
                            Report: {room.reportStatus}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-xs text-slate-400">
                        Role: <span className="text-slate-200">{room.jobRole}</span> ·{' '}
                        Participants: {room.participantCount}/{room.maxParticipants}
                        {room.inviteCode ? (
                          <>
                            {' '}
                            · Code:{' '}
                            <span className="font-mono text-slate-200">{room.inviteCode}</span>
                          </>
                        ) : null}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      {room.myRole === 'interviewer' && room.status !== 'completed' ? (
                        <button
                          type="button"
                          onClick={() => handleCopyInvite(room)}
                          className="cursor-pointer rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
                        >
                          {copiedRoomId === room.id ? 'Copied!' : 'Copy link'}
                        </button>
                      ) : null}
                      {room.status === 'completed' || room.reportStatus === 'published' ? (
                        <Link
                          to={`/rooms/${room.id}/report`}
                          className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-200 transition hover:bg-sky-500/20"
                        >
                          {room.myRole === 'interviewer' ? 'Report' : 'Feedback'}
                        </Link>
                      ) : null}
                      <Link
                        to={`/rooms/${room.id}`}
                        className="rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
                      >
                        {room.status === 'completed' ? 'View history' : 'Open room'}
                      </Link>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
