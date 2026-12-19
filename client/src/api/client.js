import axios from 'axios';
import { config } from '../config/env.js';
import {
  getAccessToken,
  notifyAuthFailure,
  setAccessToken,
} from './tokenStore.js';

const AUTH_ENDPOINTS_WITHOUT_REFRESH = [
  '/auth/login',
  '/auth/register',
  '/auth/refresh',
  '/auth/logout',
];

/**
 * Centralized Axios instance shared across all frontend API modules.
 * - `withCredentials: true` sends the HttpOnly refresh cookie on /api/auth calls.
 * - Request interceptor injects the in-memory Bearer access token.
 * - Response interceptor handles single-flight token refresh on 401 without
 *   infinite retry loops or duplicate concurrent refresh calls.
 */
export const apiClient = axios.create({
  baseURL: config ? `${config.apiBaseUrl}/api` : '/api',
  timeout: 8000,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Single-flight promise shared by concurrent 401 retries AND React StrictMode double-mounts.
let activeRefreshPromise = null;

/**
 * Calls POST /api/auth/refresh at most once concurrently.
 * Multiple callers awaiting during an in-flight refresh share the same result,
 * preventing accidental refresh-token reuse revocation.
 */
export function refreshSessionOnce() {
  if (!activeRefreshPromise) {
    activeRefreshPromise = apiClient
      .post('/auth/refresh')
      .then((response) => {
        const nextToken = response.data?.accessToken ?? null;
        if (!nextToken) {
          throw new Error('Refresh response did not include an access token.');
        }
        setAccessToken(nextToken);
        return response.data;
      })
      .finally(() => {
        activeRefreshPromise = null;
      });
  }

  return activeRefreshPromise;
}

function attachNormalizedError(error) {
  const serverPayload = error.response?.data;
  const status = error.response?.status ?? null;
  const message =
    serverPayload?.error?.message ||
    error.message ||
    'Unable to reach the backend server.';

  error.normalized = {
    status,
    code: serverPayload?.error?.code ?? null,
    message,
    details: serverPayload?.error?.details ?? null,
    payload: serverPayload ?? null,
  };
  return error;
}

function shouldSkipRefresh(requestUrl = '') {
  return AUTH_ENDPOINTS_WITHOUT_REFRESH.some((path) =>
    requestUrl.includes(path)
  );
}

apiClient.interceptors.request.use((reqConfig) => {
  const token = getAccessToken();
  if (token) {
    reqConfig.headers = reqConfig.headers || {};
    reqConfig.headers.Authorization = `Bearer ${token}`;
  }
  return reqConfig;
});

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    const status = error.response?.status;

    const canAttemptRefresh =
      status === 401 &&
      originalRequest &&
      !originalRequest._retry &&
      !shouldSkipRefresh(originalRequest.url);

    if (canAttemptRefresh) {
      originalRequest._retry = true;

      try {
        const data = await refreshSessionOnce();
        originalRequest.headers = originalRequest.headers || {};
        originalRequest.headers.Authorization = `Bearer ${data.accessToken}`;
        return apiClient(originalRequest);
      } catch (refreshError) {
        notifyAuthFailure();
        return Promise.reject(attachNormalizedError(refreshError));
      }
    }

    return Promise.reject(attachNormalizedError(error));
  }
);
