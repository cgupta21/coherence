import { ApiError, NetworkError } from "./api";

export function authenticationFeedback(error: unknown): string {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return "You’re offline. Connect to sign in; account-specific drafts remain on this device.";
  if (error instanceof NetworkError) return error.kind === "timeout" ? "The request timed out. Check your connection, then retry." : "Cannot reach the server. Check your connection, then retry.";
  if (error instanceof ApiError) {
    if (error.status === 401) return "Email or password is incorrect. Check both and retry.";
    if (error.status === 503 || error.status === 502) return "The server is starting or temporarily unavailable. Wait a moment, then retry.";
    if (error.status === 429) return "Too many attempts. Wait a few minutes, then retry.";
    if (error.status === 409) return "Could not create that account. Try signing in or use another email address.";
  }
  return "Could not complete authentication. Check your details and retry.";
}
