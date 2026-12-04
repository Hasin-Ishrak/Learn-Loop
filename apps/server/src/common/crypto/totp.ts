import { createHmac, timingSafeEqual } from "node:crypto";

import { TOTP_DIGITS, TOTP_PERIOD_SECONDS } from "@learnloop/shared";

/**
 * RFC 4226 HOTP / RFC 6238 TOTP on node:crypto (HMAC-SHA1, the algorithm
 * every authenticator app supports). No dependency; tested against the
 * published RFC vectors.
 */

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** RFC 4648 base32 without padding (what authenticator apps expect). */
export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** RFC 4226 section 5.3: dynamic truncation of HMAC-SHA1(secret, counter). */
export function hotp(
  secret: Uint8Array,
  counter: number,
  digits: number = TOTP_DIGITS,
): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", secret).update(message).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary =
    ((mac[offset]! & 0x7f) << 24) |
    (mac[offset + 1]! << 16) |
    (mac[offset + 2]! << 8) |
    mac[offset + 3]!;
  return (binary % 10 ** digits).toString().padStart(digits, "0");
}

/** The RFC 6238 time step for a moment (30 s steps from the Unix epoch). */
export function totpStep(at: Date): number {
  return Math.floor(at.getTime() / 1000 / TOTP_PERIOD_SECONDS);
}

/**
 * Checks a code against the steps around `at` (one step either side, for
 * clock drift). Returns the matching step, or null. Every candidate is
 * compared in constant time. Replay protection is the caller's job: accept
 * the step only if it is newer than the last one used.
 */
export function matchTotp(
  secret: Uint8Array,
  code: string,
  at: Date,
): number | null {
  const now = totpStep(at);
  const presented = Buffer.from(code);
  let matched: number | null = null;
  for (const step of [now - 1, now, now + 1]) {
    const expected = Buffer.from(hotp(secret, step));
    const equal =
      expected.length === presented.length &&
      timingSafeEqual(expected, presented);
    if (equal && matched === null) matched = step;
  }
  return matched;
}

/** otpauth:// URI for authenticator apps (Key Uri Format). */
export function otpauthUri(input: {
  secret: Uint8Array;
  account: string;
  issuer: string;
}): string {
  const label = encodeURIComponent(`${input.issuer}:${input.account}`);
  const params = new URLSearchParams({
    secret: base32Encode(input.secret),
    issuer: input.issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}
