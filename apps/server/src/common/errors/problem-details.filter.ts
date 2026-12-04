import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { ClsService } from "nestjs-cls";

import { CORRELATION_ID_KEY } from "../context/context.module.js";
import { ProblemException, sendProblem, titleFor } from "./problem.js";

/**
 * Global filter: every error leaves the API as an RFC 9457 problem
 * (spec 14.7). Unknown errors become a bare 500 — no message, stack trace or
 * SQL ever reaches the client; they are logged server-side instead.
 */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemDetailsFilter.name);

  constructor(private readonly cls: ClsService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request>();
    const correlationId = this.cls.isActive()
      ? this.cls.get<string | undefined>(CORRELATION_ID_KEY)
      : undefined;
    const instance = req.path;

    if (exception instanceof ProblemException) {
      sendProblem(res, exception.getStatus(), {
        ...exception.init,
        title: exception.init.title ?? titleFor(exception.getStatus()),
        correlationId,
        instance,
      });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status >= 500) {
        this.logger.error({ err: exception }, "http exception");
      }
      // Nest's built-in 4xx messages (e.g. "Cannot GET /x", JSON parse
      // errors) are safe; 5xx details are never exposed.
      const detail = status < 500 ? messageOf(exception) : undefined;
      sendProblem(res, status, {
        title: titleFor(status),
        detail,
        correlationId,
        instance,
      });
      return;
    }

    this.logger.error({ err: exception }, "unhandled error");
    sendProblem(res, 500, { correlationId, instance });
  }
}

function messageOf(exception: HttpException): string | undefined {
  const response = exception.getResponse();
  if (typeof response === "string") return response;
  if (response && typeof response === "object" && "message" in response) {
    const message = (response as { message: unknown }).message;
    if (typeof message === "string") return message;
    if (Array.isArray(message)) return message.join("; ");
  }
  return undefined;
}
