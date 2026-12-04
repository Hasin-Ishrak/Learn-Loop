import { describe, expect, it } from "vitest";

import { canonicalJson } from "./idempotency.interceptor.js";

describe("canonicalJson (idempotency fingerprint)", () => {
  it("ignores object key order, at any depth", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, 2], c: null } })).toBe(
      canonicalJson({ a: { c: null, d: [1, 2] }, b: 1 }),
    );
  });

  it("still distinguishes values, array order and types", () => {
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ a: "1" }));
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
    expect(canonicalJson({ a: undefined })).toBe(canonicalJson({}));
    expect(canonicalJson(undefined)).toBe("null");
  });
});
