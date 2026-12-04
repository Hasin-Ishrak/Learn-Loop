import { HttpException } from "@nestjs/common";
import { createProblem, type ProblemDetails } from "@learnloop/shared";
import type { Response } from "express";
import type { ZodTypeAny, z } from "zod";

/** Reason phrases used as RFC 9457 `title` for plain HttpExceptions. */
const TITLES: Record<number, string> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  409: "Conflict",
  413: "Payload Too Large",
  415: "Unsupported Media Type",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  500: "Internal Server Error",
  503: "Service Unavailable",
};

export function titleFor(status: number): string {
  return TITLES[status] ?? (status >= 500 ? "Server Error" : "Request Error");
}

export interface ProblemInit {
  title?: string | undefined;
  detail?: string | undefined;
  errors?: { path: string; message: string }[] | undefined;
  /** Extra response headers, e.g. Retry-After or WWW-Authenticate. */
  headers?: Record<string, string> | undefined;
}

/**
 * An error that maps 1:1 to an RFC 9457 problem (spec 14.7). Only put text
 * in `detail` that is safe for any caller to read.
 */
export class ProblemException extends HttpException {
  constructor(
    status: number,
    readonly init: ProblemInit = {},
  ) {
    super(init.detail ?? titleFor(status), status);
  }
}

/** Parses untrusted input or throws a 400 problem listing every issue. */
export function parseOrThrow<S extends ZodTypeAny>(
  schema: S,
  value: unknown,
): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ProblemException(400, {
      title: "Validation failed",
      errors: result.error.issues.map((issue) => ({
        path: issue.path.join(".") || "(root)",
        message: issue.message,
      })),
    });
  }
  return result.data;
}

/** Writes a problem directly (for Express middleware outside Nest's filters). */
export function sendProblem(
  res: Response,
  status: number,
  init: ProblemInit & {
    correlationId?: string | undefined;
    instance?: string | undefined;
  } = {},
): void {
  const body: ProblemDetails = createProblem({
    status,
    title: init.title ?? titleFor(status),
    detail: init.detail,
    errors: init.errors,
    instance: init.instance,
    correlationId: init.correlationId,
  });
  for (const [name, value] of Object.entries(init.headers ?? {})) {
    res.setHeader(name, value);
  }
  res
    .status(status)
    .type("application/problem+json")
    .send(JSON.stringify(body));
}
