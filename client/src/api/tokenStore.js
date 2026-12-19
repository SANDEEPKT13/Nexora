/**
 * In-memory access token store.
 *
 * Security invariant: access tokens are NEVER written to localStorage or
 * sessionStorage. Keeping them only in JS memory limits XSS exposure, while
 * the rotating HttpOnly refresh cookie restores the session across reloads.
 */
let accessToken = null;
let onAuthFailureHandler = null;

export function getAccessToken() {
  return accessToken;
}

export function setAccessToken(token) {
  accessToken = token || null;
}

export function clearAccessToken() {
  accessToken = null;
}

export function registerAuthFailureHandler(handler) {
  onAuthFailureHandler = typeof handler === 'function' ? handler : null;
  return () => {
    if (onAuthFailureHandler === handler) {
      onAuthFailureHandler = null;
    }
  };
}

export function notifyAuthFailure() {
  clearAccessToken();
  if (onAuthFailureHandler) {
    onAuthFailureHandler();
  }
}
