import { Controller, Get, HttpStatus, Res } from "@nestjs/common";
import type { Response } from "express";
import type { HealthResponse } from "@learnloop/shared";
import { Public } from "../auth/access-policy.js";
import { HealthService } from "./health.service.js";

/**
 * Probes are public. A failing readiness check is not an error: it returns
 * 503 with the HealthResponse contract (validated by the web app), not an
 * RFC 9457 problem.
 */
@Public()
@Controller("health")
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get("live")
  live(): HealthResponse {
    return this.healthService.live();
  }

  @Get("ready")
  async ready(
    @Res({ passthrough: true }) res: Response,
  ): Promise<HealthResponse> {
    const result = await this.healthService.ready();
    if (result.status !== "ok") res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return result;
  }
}
