import { z } from "zod";

/**
 * Single source of truth for BullMQ queue names.
 * New queues must be added here first, then registered via BullModule.registerQueue.
 */
export const QUEUE_NAMES = {
  /** Outbound email/SMS (Module 1.3+). */
  notify: "notify",
  /** Used only by @learnloop/server integration tests in a throwaway Redis. */
  testIntegration: "test-integration",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

/** Job names on the notify queue. */
export const NOTIFY_JOBS = {
  emailInvite: "email.invite",
  smsOtp: "sms.otp",
} as const;

/**
 * Sends an institution invite. Carries ids only: the worker mints the invite
 * token right before sending, so no secret or address is stored in Redis.
 */
export const EmailInviteJobSchema = z.object({
  institutionId: z.string().uuid(),
  inviteId: z.string().uuid(),
  invitedBy: z.string().uuid(),
});
export type EmailInviteJob = z.infer<typeof EmailInviteJobSchema>;

/**
 * Sends a login/signup OTP by SMS (Module 1.5). Ids only: the worker mints
 * the code and reads the phone from the challenge row.
 */
export const SmsOtpJobSchema = z.object({ challengeId: z.string().uuid() });
export type SmsOtpJob = z.infer<typeof SmsOtpJobSchema>;
