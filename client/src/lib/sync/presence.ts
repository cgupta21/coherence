import type { Awareness } from "y-protocols/awareness";

/** Document presence follows activity, not the existence of a socket or login cookie. */
export function trackDocumentPresence(awareness: Awareness, idleMs = 60_000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const away = () => {
    awareness.setLocalState({ ...awareness.getLocalState(), away: true, editing: false, typing: false,
      cursor: null, selection: null });
  };
  const active = () => {
    if (timer) clearTimeout(timer);
    if (document.visibilityState === "hidden") { away(); return; }
    if (awareness.getLocalState()?.away !== false) awareness.setLocalStateField("away", false);
    timer = setTimeout(away, idleMs);
  };
  const events = ["pointerdown", "pointermove", "keydown", "focus"] as const;
  events.forEach((event) => window.addEventListener(event, active, { passive: true }));
  document.addEventListener("visibilitychange", active);
  active();
  return () => {
    if (timer) clearTimeout(timer);
    events.forEach((event) => window.removeEventListener(event, active));
    document.removeEventListener("visibilitychange", active);
  };
}
