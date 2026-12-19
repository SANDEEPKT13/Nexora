/**
 * Extracts a normalized invitation code whether a user pastes a raw code
 * (e.g. "NX-ABCD-EFGH") or a full shareable URL ("http://localhost:5173/join/NX-ABCD-EFGH").
 */
export function extractInviteCode(rawInput) {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return '';

  try {
    const url = new URL(trimmed);
    const match = url.pathname.match(/\/join\/([^/]+)/i);
    if (match?.[1]) {
      return decodeURIComponent(match[1]).trim().toUpperCase();
    }
  } catch {
    // Not a URL — treat as a raw invitation code.
  }

  return trimmed.toUpperCase();
}

export function buildInviteUrl(inviteCode) {
  return `${window.location.origin}/join/${encodeURIComponent(inviteCode)}`;
}
