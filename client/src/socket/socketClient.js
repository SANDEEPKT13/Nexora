import { io } from 'socket.io-client';
import { config } from '../config/env.js';
import { getAccessToken } from '../api/tokenStore.js';

/**
 * Creates an authenticated Socket.io client bound to the Express server origin.
 * Passing `auth` as a function ensures every reconnect reads the latest
 * in-memory JWT access token after automatic refreshes.
 */
export function createRoomSocket() {
  return io(config.apiBaseUrl, {
    autoConnect: false,
    withCredentials: true,
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: 8,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    auth: (callback) => {
      callback({ token: getAccessToken() || '' });
    },
  });
}
