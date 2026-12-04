import { describe, expect, it } from "vitest";

import type { ConfigService } from "../config/config.module.js";
import { SecretBox, SecretBoxError } from "./secret-box.js";

function box(byte: number): SecretBox {
  const config = {
    get: () => Buffer.alloc(32, byte).toString("base64"),
  } as unknown as ConfigService;
  return new SecretBox(config);
}

describe("SecretBox (AES-256-GCM)", () => {
  const secret = Buffer.from("12345678901234567890");

  it("round-trips and never repeats a ciphertext", () => {
    const a = box(1).encrypt(secret, "totp:user-1");
    const b = box(1).encrypt(secret, "totp:user-1");
    expect(a).not.toBe(b);
    expect(a).not.toContain(secret.toString("base64url"));
    expect(box(1).decrypt(a, "totp:user-1").equals(secret)).toBe(true);
  });

  it("rejects another context, another key and a tampered ciphertext", () => {
    const sealed = box(1).encrypt(secret, "totp:user-1");
    expect(() => box(1).decrypt(sealed, "totp:user-2")).toThrow(SecretBoxError);
    expect(() => box(2).decrypt(sealed, "totp:user-1")).toThrow(SecretBoxError);
    const parts = sealed.split(".");
    const ct = Buffer.from(parts[3]!, "base64url");
    ct[0] = ct[0]! ^ 1;
    parts[3] = ct.toString("base64url");
    expect(() => box(1).decrypt(parts.join("."), "totp:user-1")).toThrow(
      SecretBoxError,
    );
    expect(() => box(1).decrypt("garbage", "totp:user-1")).toThrow(
      SecretBoxError,
    );
  });
});
