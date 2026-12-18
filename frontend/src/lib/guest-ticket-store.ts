// A guest's own ticket (number + secret) kept in this browser, so the chat opens again after a refresh or a later visit.
import { savedGuestKey, type GuestKey } from "./complaints";

const KEY = "admin-shops-guest-ticket";

export function loadGuestKey(): GuestKey | null {
  try {
    return savedGuestKey(window.localStorage.getItem(KEY));
  } catch {
    return null; // storage blocked: the guest can still type the Ticket ID and secret
  }
}
export function saveGuestKey(key: GuestKey) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(key));
  } catch {
    // storage blocked: the chat still works until the page is closed
  }
}
export function clearGuestKey() {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // nothing saved
  }
}
