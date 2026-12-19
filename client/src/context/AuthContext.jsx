import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  loginRequest,
  logoutRequest,
  refreshRequest,
  registerRequest,
} from '../api/auth.js';
import {
  clearAccessToken,
  registerAuthFailureHandler,
  setAccessToken,
} from '../api/tokenStore.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [isInitializing, setIsInitializing] = useState(true);

  useEffect(() => {
    // Keep React state in sync when an Axios token refresh fails.
    const unregister = registerAuthFailureHandler(() => {
      setUser(null);
    });

    let active = true;

    // Restore session via HttpOnly refresh cookie on initial page load.
    // `refreshSessionOnce` deduplicates React 18 StrictMode's double effect
    // so the rotated token is never mistakenly flagged as a reuse attack.
    refreshRequest()
      .then((data) => {
        if (active && data?.user) {
          setUser(data.user);
        }
      })
      .catch(() => {
        clearAccessToken();
        if (active) {
          setUser(null);
        }
      })
      .finally(() => {
        if (active) {
          setIsInitializing(false);
        }
      });

    return () => {
      active = false;
      unregister();
    };
  }, []);

  const login = useCallback(async (credentials) => {
    const data = await loginRequest(credentials);
    setAccessToken(data.accessToken);
    setUser(data.user);
    return data.user;
  }, []);

  const register = useCallback(async (payload) => {
    const data = await registerRequest(payload);
    setAccessToken(data.accessToken);
    setUser(data.user);
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    try {
      await logoutRequest();
    } finally {
      // Always clear local state even if the server request fails or cookie expired.
      clearAccessToken();
      setUser(null);
    }
  }, []);

  const value = useMemo(
    () => ({
      user,
      isAuthenticated: Boolean(user),
      isInitializing,
      login,
      register,
      logout,
    }),
    [user, isInitializing, login, register, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>.');
  }
  return ctx;
}
