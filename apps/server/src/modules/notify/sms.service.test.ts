import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConfigService } from "../../common/config/config.module.js";
import { ConsoleSmsSender, maskPhone } from "./sms.service.js";

function senderFor(nodeEnv: "development" | "test" | "production") {
  const config = { get: () => nodeEnv } as unknown as ConfigService;
  return new ConsoleSmsSender(config);
}

/** Everything the sender logged, as one string. */
function captureLogs() {
  const lines: string[] = [];
  for (const level of ["log", "warn", "error", "debug", "verbose"] as const) {
    vi.spyOn(Logger.prototype, level).mockImplementation((...args) => {
      lines.push(JSON.stringify(args));
    });
  }
  return () => lines.join("\n");
}

const SMS = {
  to: "+8801712345678",
  text: "Your LearnLoop code is 482913. It expires in 5 minutes.",
};

describe("ConsoleSmsSender (SMS_PROVIDER=console)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("prints the message in development, with the number masked", async () => {
    const logs = captureLogs();
    await senderFor("development").send(SMS);
    expect(logs()).toContain("482913");
    expect(logs()).not.toContain("+8801712345678");
  });

  it.each(["test", "production"] as const)(
    "never logs the code or the number in %s",
    async (env) => {
      const logs = captureLogs();
      await senderFor(env).send(SMS);
      expect(logs()).toContain("sms.console.suppressed");
      expect(logs()).not.toContain("482913");
      expect(logs()).not.toContain("1712345678");
    },
  );

  it("masks all but the last 3 digits", () => {
    expect(maskPhone("+8801712345678")).toBe("+880*******678");
  });
});
