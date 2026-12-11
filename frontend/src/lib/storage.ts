/**
 * Chat history lives only in this browser (localStorage), never on the server:
 * we do not collect or train on user chats (OWASP LLM02, LLM04).
 * Every access is wrapped in try/catch: storage can be full, disabled (private
 * mode) or hold junk written by an older version.
 */

import type { Reply } from "./api";

export interface StoredMessage {
  id: string;
  role: "user" | "bot";
  text: string;
  reply?: Reply;
  vote?: "up" | "down";
  at: number;
}

const KEY = "offcon-chat-v1";
const MAX = 100;

export function loadHistory(): StoredMessage[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return [];
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    // Keep only well-formed entries: storage is user-controlled input too.
    return data.filter(
      (m): m is StoredMessage =>
        typeof m === "object" &&
        m !== null &&
        typeof (m as StoredMessage).id === "string" &&
        ((m as StoredMessage).role === "user" || (m as StoredMessage).role === "bot") &&
        typeof (m as StoredMessage).text === "string",
    );
  } catch {
    return [];
  }
}

export function saveHistory(messages: StoredMessage[]): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(messages.slice(-MAX)));
  } catch {
    // Quota exceeded or storage disabled: the chat still works, it just isn't remembered.
  }
}

export function clearHistory(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}
