import { randomBytes } from "node:crypto";

interface TicketEntry {
  userId: string;
  docId: string;
  expiresAt: number;
}

const tickets = new Map<string, TicketEntry>();

/**
 * Generate a short-lived (default 60s), single-use ticket bound to a user and document.
 */
export function createWsTicket(userId: string, docId: string, ttlMs = 60_000): string {
  const now = Date.now();
  // Prune expired tickets
  for (const [key, entry] of tickets.entries()) {
    if (entry.expiresAt <= now) {
      tickets.delete(key);
    }
  }

  const ticket = randomBytes(24).toString("base64url");
  tickets.set(ticket, {
    userId,
    docId,
    expiresAt: now + ttlMs,
  });
  return ticket;
}

/**
 * Verify and consume a ticket.
 * Enforces single-use by deleting it immediately upon lookup.
 * Returns the bound userId if valid, or null if invalid, expired, reused, or docId mismatched.
 * Never logs the ticket.
 */
export function consumeWsTicket(ticket: string | null | undefined, docId: string): string | null {
  if (!ticket) return null;
  const entry = tickets.get(ticket);
  if (!entry) return null;

  // Single-use: delete immediately regardless of outcome
  tickets.delete(ticket);

  const now = Date.now();
  if (now > entry.expiresAt) return null;
  if (entry.docId !== docId) return null;

  return entry.userId;
}

export function resetWsTicketsForTesting(): void {
  tickets.clear();
}
