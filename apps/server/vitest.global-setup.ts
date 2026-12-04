import {
  startIntegrationEnvironment,
  type IntegrationEnvironment,
} from "@learnloop/testing";

let environment: IntegrationEnvironment | undefined;

export async function setup(): Promise<void> {
  environment = await startIntegrationEnvironment({
    postgres: true,
    redis: true,
  });
  Object.assign(process.env, environment.vars);
}

export async function teardown(): Promise<void> {
  await environment?.stop();
}
