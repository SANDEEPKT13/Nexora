import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

export function GuestOnlyRoute({ children }) {
  const { isAuthenticated, isInitializing } = useAuth();

  if (isInitializing) {
    return (
      <div className="flex min-h-screen items-center justify-center px-6">
        <div className="flex items-center gap-3 text-sm text-slate-300">
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-sky-400" />
          Checking session...
        </div>
      </div>
    );
  }

  if (isAuthenticated) {
    return <Navigate to="/dashboard" replace />;
  }

  return children;
}
