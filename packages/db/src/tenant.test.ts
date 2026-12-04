import { describe, expect, it, vi } from "vitest";

import type { Db } from "./client.js";
import { withLookup, withTenant, withUser } from "./tenant.js";

const USER = "6f1c2a7e-2c1b-4b9e-9d55-1b0f8a3c2d10";
const INST = "0b6c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d";

function fakeDb() {
  const transaction = vi.fn();
  return { db: { transaction } as unknown as Db, transaction };
}

describe("context helpers reject bad input before opening a transaction", () => {
  it("withTenant rejects a non-UUID institution id", async () => {
    const { db, transaction } = fakeDb();
    await expect(
      withTenant(
        db,
        { institutionId: "1 OR 1=1", userId: USER },
        async () => 1,
      ),
    ).rejects.toThrow(/institutionId must be a UUID/);
    expect(transaction).not.toHaveBeenCalled();
  });

  it("withTenant rejects a non-UUID user id", async () => {
    const { db, transaction } = fakeDb();
    await expect(
      withTenant(db, { institutionId: INST, userId: "" }, async () => 1),
    ).rejects.toThrow(/userId must be a UUID/);
    expect(transaction).not.toHaveBeenCalled();
  });

  it("withUser rejects a non-UUID user id", async () => {
    const { db, transaction } = fakeDb();
    await expect(withUser(db, "nope", async () => 1)).rejects.toThrow(
      /userId must be a UUID/,
    );
    expect(transaction).not.toHaveBeenCalled();
  });

  it("withLookup rejects a short hash", async () => {
    const { db, transaction } = fakeDb();
    await expect(withLookup(db, "abc", async () => 1)).rejects.toThrow(
      /full-length hash/,
    );
    expect(transaction).not.toHaveBeenCalled();
  });
});
