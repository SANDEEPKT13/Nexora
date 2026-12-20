/**
 * In-memory registry tracking active STT and Evaluation AbortControllers and concurrency.
 *
 * When a participant revokes consent or the interview ends, calling `abortRoomSessions()`
 * immediately cancels every pending HTTP call (both STT and live evaluation) for that room.
 */
const activeControllersByRoom = new Map(); // roomId -> Set<AbortController>
const activeCountByRoom = new Map(); // roomId -> number
const activeEvalCountByRoom = new Map(); // roomId -> number

function registerController(key, controller) {
  if (!activeControllersByRoom.has(key)) {
    activeControllersByRoom.set(key, new Set());
  }
  activeControllersByRoom.get(key).add(controller);
}

function unregisterController(key, controller) {
  const set = activeControllersByRoom.get(key);
  if (set) {
    set.delete(controller);
    if (set.size === 0) activeControllersByRoom.delete(key);
  }
}

export function tryAcquireSttSlot(roomId, maxConcurrent) {
  const key = String(roomId);
  const current = activeCountByRoom.get(key) || 0;
  if (current >= maxConcurrent) {
    return null;
  }

  activeCountByRoom.set(key, current + 1);
  const controller = new AbortController();
  registerController(key, controller);

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    unregisterController(key, controller);

    const nextCount = Math.max(0, (activeCountByRoom.get(key) || 1) - 1);
    if (nextCount === 0) activeCountByRoom.delete(key);
    else activeCountByRoom.set(key, nextCount);
  };

  return { controller, release };
}

export function tryAcquireEvalSlot(roomId, maxConcurrent = 1) {
  const key = String(roomId);
  const current = activeEvalCountByRoom.get(key) || 0;
  if (current >= maxConcurrent) {
    return null;
  }

  activeEvalCountByRoom.set(key, current + 1);
  const controller = new AbortController();
  registerController(key, controller);

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    unregisterController(key, controller);

    const nextCount = Math.max(0, (activeEvalCountByRoom.get(key) || 1) - 1);
    if (nextCount === 0) activeEvalCountByRoom.delete(key);
    else activeEvalCountByRoom.set(key, nextCount);
  };

  return { controller, release };
}

export function abortRoomSessions(roomId) {
  const key = String(roomId);
  const set = activeControllersByRoom.get(key);
  if (!set) return 0;

  let count = 0;
  for (const controller of set) {
    try {
      controller.abort();
      count += 1;
    } catch {
      // Ignore already-aborted controllers.
    }
  }
  return count;
}
