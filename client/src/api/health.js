import { apiClient } from './client.js';

/**
 * Fetches live backend & database status from Express GET /api/health.
 * Treats HTTP 503 ("degraded") as a valid health payload so the UI can show
 * that the Express server is reachable while MongoDB is disconnected.
 */
export async function fetchBackendHealth() {
  try {
    const response = await apiClient.get('/health');
    return {
      reachable: true,
      httpStatus: response.status,
      data: response.data,
    };
  } catch (error) {
    if (error.response?.status === 503 && error.response?.data) {
      return {
        reachable: true,
        httpStatus: 503,
        data: error.response.data,
      };
    }

    return {
      reachable: false,
      httpStatus: error.normalized?.status ?? null,
      data: null,
      errorMessage: error.normalized?.message || 'Backend is unreachable.',
    };
  }
}
