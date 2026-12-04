import { Injectable } from "@nestjs/common";
import { hash, verify, type Algorithm, type Options } from "@node-rs/argon2";

/**
 * Argon2id (FR-1.1) with the OWASP-recommended minimum parameters:
 * m = 19 MiB, t = 2, p = 1. `Algorithm` is a const enum that does not exist
 * at runtime, so the numeric value (2 = Argon2id) is used.
 */
const ARGON2ID = 2 as Algorithm;
const OPTIONS: Options = {
  algorithm: ARGON2ID,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
};

@Injectable()
export class PasswordService {
  /** Hash of a random string, verified against when the user does not exist. */
  private dummyHash: Promise<string> | undefined;

  hash(password: string): Promise<string> {
    return hash(password, OPTIONS);
  }

  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false; // malformed hash: treat as a mismatch, never as a 500
    }
  }

  /**
   * Spends the same work as a real verification so that "unknown email" and
   * "wrong password" take comparable time (no user enumeration by timing).
   */
  async verifyDummy(password: string): Promise<false> {
    this.dummyHash ??= hash(`dummy:${Math.random()}`, OPTIONS);
    await this.verify(await this.dummyHash, password);
    return false;
  }
}
