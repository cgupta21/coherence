/** Verified server-side authentication metadata; never taken from URL/body fields. */
export interface Session {
  oauthAt?: number;
  userId: string;
  tokenVersion: number;
  expiresAt: number;
}

export function sessionFresh(session: Pick<Session, "expiresAt">, now = Date.now()): boolean {
  return Number.isFinite(session.expiresAt) && now < session.expiresAt;
}

// Synchronous notification closes even sockets still waiting for a room load.
const listeners = new Set<(userId: string) => void>();
export function onSessionInvalidated(listener: (userId: string) => void) {
  listeners.add(listener);
}
export function invalidateSessions(userId: string) {
  for (const listener of listeners) listener(userId);
}
