import { describe, expect, it } from "vitest";

import { ProblemException } from "../errors/problem.js";
import { requireE164, toE164 } from "./phone.js";

describe("phone numbers (E.164, default region BD)", () => {
  it("normalises Bangladeshi numbers in common formats", () => {
    for (const input of [
      "01712345678",
      "+8801712345678",
      "+880 1712-345678",
      "8801712345678",
    ]) {
      expect(toE164(input), input).toBe("+8801712345678");
    }
  });

  it("keeps numbers with another country code", () => {
    expect(toE164("+44 20 7946 0958")).toBe("+442079460958");
  });

  it("rejects invalid numbers with a 400 problem", () => {
    for (const input of ["123", "not a phone", "0171234"]) {
      expect(toE164(input), input).toBeUndefined();
    }
    let error: unknown;
    try {
      requireE164("123");
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ProblemException);
    expect((error as ProblemException).getStatus()).toBe(400);
  });
});
