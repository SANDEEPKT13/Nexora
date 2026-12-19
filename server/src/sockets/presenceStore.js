/**
 * Tracks online participant sockets per room in memory (no Redis needed yet).
 *
 * Mapping `roomId -> Map<userId, Set<socketId>>` ensures closing one browser
 * tab does not mark a user offline while another tab is still connected.
 */
export function createPresenceStore() {
  const rooms = new Map();

  function add(roomId, userId, socketId) {
    if (!rooms.has(roomId)) {
      rooms.set(roomId, new Map());
    }
    const users = rooms.get(roomId);
    if (!users.has(userId)) {
      users.set(userId, new Set());
    }
    users.get(userId).add(socketId);
    return listOnlineUserIds(roomId);
  }

  function remove(roomId, userId, socketId) {
    const users = rooms.get(roomId);
    if (!users) return [];

    const sockets = users.get(userId);
    if (sockets) {
      sockets.delete(socketId);
      if (sockets.size === 0) {
        users.delete(userId);
      }
    }

    if (users.size === 0) {
      rooms.delete(roomId);
    }

    return listOnlineUserIds(roomId);
  }

  function listOnlineUserIds(roomId) {
    const users = rooms.get(roomId);
    return users ? Array.from(users.keys()) : [];
  }

  return { add, remove, listOnlineUserIds };
}
