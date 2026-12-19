/**
 * Validates and exposes public browser-safe configuration.
 * Remember: everything prefixed with VITE_ is embedded in client JavaScript
 * and visible to end users — never store secrets here.
 */
function readPublicEnv() {
  const rawApiBaseUrl = import.meta.env.VITE_API_BASE_URL;
  const rawAppName = import.meta.env.VITE_APP_NAME || 'NEXORA';

  if (!rawApiBaseUrl || typeof rawApiBaseUrl !== 'string') {
    throw new Error(
      'Missing VITE_API_BASE_URL. Copy client/.env.example to client/.env and set the backend URL.'
    );
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(rawApiBaseUrl);
  } catch {
    throw new Error(`Invalid VITE_API_BASE_URL: "${rawApiBaseUrl}" is not a valid URL.`);
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('VITE_API_BASE_URL must use the http:// or https:// protocol.');
  }

  return Object.freeze({
    apiBaseUrl: rawApiBaseUrl.replace(/\/+$/, ''),
    appName: rawAppName.trim() || 'NEXORA',
  });
}

let configError = null;
let config = null;

try {
  config = readPublicEnv();
} catch (err) {
  configError = err;
}

export { config, configError };
