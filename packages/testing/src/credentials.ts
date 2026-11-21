/**
 * Test-only credentials. These are deliberately NOT the dev credentials from
 * infra/.env and are never used by application code.
 */
export const TEST_CREDENTIALS = {
  adminUser: "postgres",
  adminPassword: "test_admin_password",
  owner: "learnloop_owner",
  ownerPassword: "test_owner_password",
  app: "learnloop_app",
  appPassword: "test_app_password",
  database: "learnloop_test",
} as const;
