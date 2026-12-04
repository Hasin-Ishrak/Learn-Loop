import { parsePhoneNumberFromString } from "libphonenumber-js";

import { ProblemException } from "../errors/problem.js";

/** Numbers without a country code are read as Bangladeshi (spec 1.1). */
export const DEFAULT_PHONE_REGION = "BD";

/** E.164 (e.g. +8801712345678), or undefined if the number is not valid. */
export function toE164(input: string): string | undefined {
  const parsed = parsePhoneNumberFromString(input, DEFAULT_PHONE_REGION);
  return parsed?.isValid() ? parsed.number : undefined;
}

/** Like toE164, but a 400 validation problem for invalid numbers. */
export function requireE164(input: string): string {
  const phone = toE164(input);
  if (!phone) {
    throw new ProblemException(400, {
      title: "Validation failed",
      errors: [{ path: "phone", message: "Invalid phone number" }],
    });
  }
  return phone;
}
