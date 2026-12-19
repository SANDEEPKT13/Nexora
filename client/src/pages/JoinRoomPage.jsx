import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { joinRoomRequest } from '../api/rooms.js';
import { extractInviteCode } from '../utils/inviteCode.js';

export function JoinRoomPage() {
  const { inviteCode } = useParams();
  const navigate = useNavigate();
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const code = extractInviteCode(inviteCode);

    if (!code) {
      setError('This invitation link is invalid.');
      return undefined;
    }

    joinRoomRequest(code)
      .then((data) => {
        if (active) {
          navigate(`/rooms/${data.room.id}`, { replace: true });
        }
      })
      .catch((err) => {
        if (active) {
          setError(
            err.normalized?.message || 'Unable to join this interview room.'
          );
        }
      });

    return () => {
      active = false;
    };
  }, [inviteCode, navigate]);

  return (
    <div className="flex min-h-screen items-center justify-center px-6">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900/80 p-8 text-center">
        {error ? (
          <>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-rose-400">
              Unable to Join
            </p>
            <h1 className="mt-2 text-xl font-semibold text-white">Invitation Error</h1>
            <p className="mt-3 text-sm text-slate-300">{error}</p>
            <Link
              to="/dashboard"
              className="mt-6 inline-block rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-sky-400"
            >
              Back to dashboard
            </Link>
          </>
        ) : (
          <div className="flex flex-col items-center gap-3">
            <span className="h-3 w-3 animate-pulse rounded-full bg-sky-400" />
            <h1 className="text-lg font-semibold text-white">Joining interview room...</h1>
            <p className="text-xs text-slate-400">
              Verifying invitation code <span className="font-mono text-slate-200">{inviteCode}</span>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
