import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

import { OTP_CODE_LENGTH } from "@learnloop/shared";

/** A uniformly random numeric code, e.g. "042917" (crypto.randomInt). */
export function newOtpCode(): string {
  return randomInt(0, 10 ** OTP_CODE_LENGTH)
    .toString()
    .padStart(OTP_CODE_LENGTH, "0");
}

/**
 * HMAC-SHA256 (hex) of a code, keyed by OTP_PEPPER and bound to its
 * challenge. A 6-digit code has too little entropy for a plain hash: without
 * the pepper, a leaked table could be reversed with 10^6 guesses.
 */
export function hashOtpCode(
  pepper: string,
  challengeId: string,
  code: string,
): string {
  return createHmac("sha256", pepper)
    .update(`${challengeId}:${code}`)
    .digest("hex");
}

/** Constant-time comparison of a presented code against the stored HMAC. */
export function otpCodeMatches(
  pepper: string,
  challengeId: string,
  code: string,
  storedHash: string,
): boolean {
  const presented = Buffer.from(hashOtpCode(pepper, challengeId, code), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return (
    presented.length === stored.length && timingSafeEqual(presented, stored)
  );
}
