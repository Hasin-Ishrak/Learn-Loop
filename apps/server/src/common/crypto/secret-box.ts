import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { Injectable } from "@nestjs/common";

import { ConfigService } from "../config/config.module.js";

const VERSION = "v1";

export class SecretBoxError extends Error {
  constructor() {
    super("secret could not be decrypted");
    this.name = "SecretBoxError";
  }
}

/**
 * AES-256-GCM for secrets at rest (spec 14.1: TOTP secrets), keyed by
 * ENCRYPTION_KEY. Format: `v1.<iv>.<tag>.<ciphertext>` (base64url), with a
 * fresh 12-byte IV per message. The caller's `context` is authenticated
 * data: a ciphertext copied to another row (another user) fails to decrypt.
 */
@Injectable()
export class SecretBox {
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    this.key = Buffer.from(config.get("ENCRYPTION_KEY"), "base64");
  }

  encrypt(plaintext: Uint8Array, context: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(context));
    const ciphertext = Buffer.concat([
      cipher.update(plaintext),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return [
      VERSION,
      iv.toString("base64url"),
      tag.toString("base64url"),
      ciphertext.toString("base64url"),
    ].join(".");
  }

  decrypt(sealed: string, context: string): Buffer {
    const [version, iv, tag, ciphertext] = sealed.split(".");
    if (version !== VERSION || !iv || !tag || ciphertext === undefined) {
      throw new SecretBoxError();
    }
    try {
      const decipher = createDecipheriv(
        "aes-256-gcm",
        this.key,
        Buffer.from(iv, "base64url"),
      );
      decipher.setAAD(Buffer.from(context));
      decipher.setAuthTag(Buffer.from(tag, "base64url"));
      return Buffer.concat([
        decipher.update(Buffer.from(ciphertext, "base64url")),
        decipher.final(),
      ]);
    } catch {
      throw new SecretBoxError();
    }
  }
}
