/** Ephemeral app presence, separate from document rooms and their Awareness cursors. */
export class WorkspacePresence {
  private users = new Map<string, Map<string, { at: number; away: boolean }>>();
  constructor(private ttlMs = 45_000) {}

  prune(at = Date.now()) {
    for (const [userId, tabs] of this.users) {
      for (const [tabId, tab] of tabs) if (at - tab.at >= this.ttlMs) tabs.delete(tabId);
      if (!tabs.size) this.users.delete(userId);
    }
  }
  touch(userId: string, tabId: string, away: boolean, at = Date.now()) {
    this.prune(at);
    const tabs = this.users.get(userId) ?? new Map();
    // Bound per-user memory even if a client keeps submitting invented tab IDs.
    if (!tabs.has(tabId) && tabs.size >= 32) return false;
    tabs.set(tabId, { at, away });
    this.users.set(userId, tabs);
    return true;
  }
  remove(userId: string, tabId?: string) {
    if (tabId) this.users.get(userId)?.delete(tabId);
    else this.users.delete(userId);
  }
  states(userIds: string[], at = Date.now()) {
    this.prune(at);
    return userIds.flatMap((userId) => {
      const tabs = this.users.get(userId);
      return tabs?.size ? [{ userId, away: [...tabs.values()].every((tab) => tab.away) }] : [];
    });
  }
}
export const workspacePresence = new WorkspacePresence();
setInterval(() => workspacePresence.prune(), 15_000).unref();
