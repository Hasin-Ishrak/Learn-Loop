import { describe, expect, it } from "vitest";

import { base32Encode, hotp, matchTotp, otpauthUri, totpStep } from "./totp.js";

// RFC 4226 / RFC 6238 test key (SHA-1).
const RFC_SECRET = Buffer.from("12345678901234567890", "ascii");

describe("HOTP / TOTP", () => {
  it("matches the RFC 4226 appendix D vectors", () => {
    const expected = [
      "755224",
      "287082",
      "359152",
      "969429",
      "338314",
      "254676",
      "287922",
      "162583",
      "399871",
      "520489",
    ];
    expected.forEach((code, counter) => {
      expect(hotp(RFC_SECRET, counter)).toBe(code);
    });
  });

  it("matches the RFC 6238 appendix B SHA-1 vectors (8 digits)", () => {
    const vectors: [number, string][] = [
      [59, "94287082"],
      [1111111109, "07081804"],
      [1111111111, "14050471"],
      [1234567890, "89005924"],
      [2000000000, "69279037"],
      [20000000000, "65353130"],
    ];
    for (const [seconds, code] of vectors) {
      expect(hotp(RFC_SECRET, totpStep(new Date(seconds * 1000)), 8)).toBe(
        code,
      );
    }
  });

  it("accepts one step of drift either way and nothing further", () => {
    const at = new Date(1_700_000_000_000);
    const step = totpStep(at);
    for (const delta of [-1, 0, 1]) {
      expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, step + delta), at)).toBe(
        step + delta,
      );
    }
    for (const delta of [-2, 2]) {
      expect(
        matchTotp(RFC_SECRET, hotp(RFC_SECRET, step + delta), at),
      ).toBeNull();
    }
    expect(matchTotp(RFC_SECRET, "12345", at)).toBeNull();
  });

  it("encodes base32 per RFC 4648 and builds an otpauth URI", () => {
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(base32Encode(RFC_SECRET)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(
      otpauthUri({
        secret: RFC_SECRET,
        account: "a@b.co",
        issuer: "LearnLoop",
      }),
    ).toBe(
      "otpauth://totp/LearnLoop%3Aa%40b.co?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=LearnLoop&algorithm=SHA1&digits=6&period=30",
    );
  });
});
