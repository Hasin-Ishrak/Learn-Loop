import { randomInt } from "node:crypto";

import { RECOVERY_CODE_ALPHABET } from "@learnloop/shared";

/** 10 characters from a 31-letter alphabet (~49 bits), crypto.randomInt. */
export function newRecoveryCode(): string {
  let code = "";
  for (let i = 0; i < 10; i++) {
    code += RECOVERY_CODE_ALPHABET[randomInt(RECOVERY_CODE_ALPHABET.length)];
  }
  return code;
}

/** Display form: xxxxx-xxxxx. */
export function formatRecoveryCode(code: string): string {
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}
