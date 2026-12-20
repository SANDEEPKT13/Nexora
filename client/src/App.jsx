import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { configError } from './config/env.js';
import { AuthProvider } from './context/AuthContext.jsx';
import { ProtectedRoute } from './components/ProtectedRoute.jsx';
import { GuestOnlyRoute } from './components/GuestOnlyRoute.jsx';
import { LandingPage } from './pages/LandingPage.jsx';
import { LoginPage } from './pages/LoginPage.jsx';
import { RegisterPage } from './pages/RegisterPage.jsx';
import { DashboardPage } from './pages/DashboardPage.jsx';
import { JoinRoomPage } from './pages/JoinRoomPage.jsx';
import { InterviewRoomPage } from './pages/InterviewRoomPage.jsx';
import { InterviewReportPage } from './pages/InterviewReportPage.jsx';
import { NotFoundPage } from './pages/NotFoundPage.jsx';

export function App() {
  // Show an explicit screen instead of crashing silently when VITE_* config is invalid.
  if (configError) {
    return (
      <div className="flex min-h-screen items-center justify-center px-6">
        <div className="max-w-lg rounded-2xl border border-rose-500/40 bg-slate-900 p-8">
          <h1 className="text-lg font-semibold text-rose-300">Configuration Error</h1>
          <p className="mt-3 text-sm leading-relaxed text-slate-300">{configError.message}</p>
        </div>
      </div>
    );
  }

  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route
            path="/login"
            element={
              <GuestOnlyRoute>
                <LoginPage />
              </GuestOnlyRoute>
            }
          />
          <Route
            path="/register"
            element={
              <GuestOnlyRoute>
                <RegisterPage />
              </GuestOnlyRoute>
            }
          />
          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <DashboardPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/join/:inviteCode"
            element={
              <ProtectedRoute>
                <JoinRoomPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/rooms/:roomId"
            element={
              <ProtectedRoute>
                <InterviewRoomPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/rooms/:roomId/report"
            element={
              <ProtectedRoute>
                <InterviewReportPage />
              </ProtectedRoute>
            }
          />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
