/**
 * Centralized Socket.io room channel naming helpers.
 *
 * Security boundary:
 * - `room:<roomId>` receives shared events for both verified participants.
 * - `room:<roomId>:interviewer` is joined ONLY by verified interviewers and
 *   will carry future AI copilot questions, live evaluations, and follow-ups.
 */
export function roomChannelName(roomId) {
  return `room:${roomId}`;
}

export function interviewerChannelName(roomId) {
  return `room:${roomId}:interviewer`;
}
