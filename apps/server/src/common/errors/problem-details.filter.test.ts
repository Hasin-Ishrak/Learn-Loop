import type { ArgumentsHost } from "@nestjs/common";
import { BadRequestException, Logger } from "@nestjs/common";
import { ClsServiceManager } from "nestjs-cls";
import { describe, expect, it, vi } from "vitest";

import { ProblemDetailsFilter } from "./problem-details.filter.js";
import { ProblemException } from "./problem.js";

function run(exception: unknown) {
  const sent: { status?: number; type?: string; body?: string } = {};
  const headers: Record<string, string> = {};
  const res = {
    status(code: number) {
      sent.status = code;
      return this;
    },
    type(t: string) {
      sent.type = t;
      return this;
    },
    send(body: string) {
      sent.body = body;
      return this;
    },
    setHeader(name: string, value: string) {
      headers[name] = value;
    },
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => res,
      getRequest: () => ({ path: "/x" }),
    }),
  } as unknown as ArgumentsHost;
  vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
  new ProblemDetailsFilter(ClsServiceManager.getClsService()).catch(
    exception,
    host,
  );
  return {
    ...sent,
    headers,
    json: JSON.parse(sent.body ?? "{}") as Record<string, unknown>,
  };
}

describe("ProblemDetailsFilter (spec 14.7)", () => {
  it("turns unknown errors into a bare 500 without leaking details", () => {
    const leak = new Error(
      'duplicate key value violates unique constraint "users_email_key" at SELECT * FROM users',
    );
    const out = run(leak);
    expect(out.status).toBe(500);
    expect(out.type).toBe("application/problem+json");
    expect(out.json).toEqual({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      instance: "/x",
    });
    expect(out.body).not.toMatch(/users|SELECT|constraint|stack/i);
  });

  it("keeps ProblemException fields and headers", () => {
    const out = run(
      new ProblemException(429, {
        detail: "Too many requests. Try again later.",
        headers: { "Retry-After": "30" },
      }),
    );
    expect(out.status).toBe(429);
    expect(out.headers["Retry-After"]).toBe("30");
    expect(out.json).toMatchObject({
      title: "Too Many Requests",
      detail: "Too many requests. Try again later.",
    });
  });

  it("maps Nest HttpExceptions to problems", () => {
    const out = run(new BadRequestException("Unexpected token in JSON"));
    expect(out.json).toMatchObject({
      status: 400,
      title: "Bad Request",
      detail: "Unexpected token in JSON",
    });
  });
});
