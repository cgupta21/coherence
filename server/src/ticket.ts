import { randomBytes } from "node:crypto";
import { onSessionInvalidated, sessionFresh, type Session } from "./session";

interface TicketEntry extends Session {
  docId: string;
  ticketExpiresAt: number;
  authority?: { credentialBinding: string; generation: string };
}

const tickets = new Map<string, TicketEntry>();
onSessionInvalidated((userId) => {
  for (const [key, entry] of tickets) if (entry.userId === userId) tickets.delete(key);
});

/**
 * Generate a short-lived (default 60s), single-use ticket bound to a user and document.
 */
export function createWsTicket(session: Session, docId: string, ttlMs = 60_000): string {
  return issue(session, docId, ttlMs);
}

export function createCommandWsTicket(session: Session & { credentialBinding: string }, docId: string, generation: string): string {
  return issue(session, docId, 60_000, { credentialBinding: session.credentialBinding, generation });
}

function issue(session: Session, docId: string, ttlMs: number, authority?: TicketEntry["authority"]) {
  const now = Date.now();
  // Prune expired tickets
  for (const [key, entry] of tickets.entries()) {
    if (entry.ticketExpiresAt <= now) {
      tickets.delete(key);
    }
  }

  const ticket = randomBytes(24).toString("base64url");
  tickets.set(ticket, {
    ...session,
    docId,
    authority,
    ticketExpiresAt: Math.min(now + Math.min(ttlMs, 60_000), session.expiresAt),
  });
  return ticket;
}

/**
 * Verify and consume a ticket.
 * Enforces single-use by deleting it immediately upon lookup.
 * Returns the issuing session if valid, or null if invalid, expired, reused, or docId mismatched.
 * Never logs the ticket.
 */
export function consumeWsTicket(ticket: string | null | undefined, docId: string): Session | null {
  const entry = consume(ticket, docId);
  if (!entry || entry.authority) return null;
  return { userId: entry.userId, tokenVersion: entry.tokenVersion, expiresAt: entry.expiresAt };
}

export function consumeCommandWsTicket(ticket: string, docId: string) {
  const entry = consume(ticket, docId);
  if (!entry?.authority) return null;
  return { userId: entry.userId, tokenVersion: entry.tokenVersion, expiresAt: entry.expiresAt, ...entry.authority };
}

function consume(ticket: string | null | undefined, docId: string): TicketEntry | null {
  if (!ticket) return null;
  const entry = tickets.get(ticket);
  if (!entry) return null;

  // Single-use: delete immediately regardless of outcome
  tickets.delete(ticket);

  const now = Date.now();
  if (now >= entry.ticketExpiresAt || !sessionFresh(entry, now)) return null;
  if (entry.docId !== docId) return null;

  return entry;
}

export function resetWsTicketsForTesting(): void {
  tickets.clear();
}
