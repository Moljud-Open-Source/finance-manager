// Random ids and tokens. Nothing here is a secret that is stored: sessions and
// API tokens live in Chancela.

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(length));
}

/** A short id for an entry: the prefix and 16 hex characters. */
export function randomId(prefix: string): string {
  return prefix + Array.from(randomBytes(8), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 32 random bytes as base64url: 43 characters. */
export function randomToken(): string {
  let text = "";
  for (const byte of randomBytes(32)) text += String.fromCharCode(byte);
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Compares in time that depends only on the lengths, never on where the texts differ. */
export function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return diff === 0;
}
