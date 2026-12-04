import { createHash, randomBytes } from "node:crypto";

/** A 256-bit random secret, base64url (43 characters). */
export function newSecretToken(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * SHA-256 (hex) of a high-entropy secret. A plain hash is enough: the input
 * has 256 bits of entropy, so it cannot be guessed from the hash.
 */
export function hashSecretToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
