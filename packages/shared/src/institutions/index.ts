import { z } from "zod";

import { EmailSchema } from "../auth/index.js";

/**
 * Institutions, switching, branches and invites (FR-1.4, Module 1.3).
 */

/** Required on POST /institutions and POST /invites (spec 14.7, ADR 0011). */
export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";
/** Set on a response that was replayed from an earlier identical request. */
export const IDEMPOTENT_REPLAYED_HEADER = "Idempotent-Replayed";
/** Printable ASCII, 1-255 characters (UUIDs recommended). */
export const IdempotencyKeySchema = z
  .string()
  .regex(/^[\x21-\x7e]{1,255}$/, "must be 1-255 printable ASCII characters");

export const MEMBERSHIP_STATUSES = [
  "invited",
  "pending_consent",
  "active",
  "suspended",
] as const;
export const MembershipStatusSchema = z.enum(MEMBERSHIP_STATUSES);
export type MembershipStatus = z.infer<typeof MembershipStatusSchema>;

const NameSchema = z.string().trim().min(1).max(200);

export const CreateInstitutionRequestSchema = z.object({ name: NameSchema });
export type CreateInstitutionRequest = z.infer<
  typeof CreateInstitutionRequestSchema
>;

export const InstitutionSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  timezone: z.string(),
  /** FR-1.3: Owner, Admin and Accountant must use 2FA here. */
  mfaRequiredForPrivileged: z.boolean(),
  createdAt: z.string().datetime(),
});
export type Institution = z.infer<typeof InstitutionSchema>;

/** An IANA time zone name the runtime knows, e.g. "Asia/Dhaka". */
export const TimezoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, "must be an IANA time zone");

/** PATCH /institutions/current (institution:manage). */
export const UpdateInstitutionRequestSchema = z
  .object({
    timezone: TimezoneSchema.optional(),
    mfaRequiredForPrivileged: z.boolean().optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.timezone !== undefined ||
      body.mfaRequiredForPrivileged !== undefined,
    "nothing to update",
  );
export type UpdateInstitutionRequest = z.infer<
  typeof UpdateInstitutionRequestSchema
>;

export const MyMembershipSchema = z.object({
  id: z.string().uuid(),
  roleId: z.string().uuid(),
  roleKey: z.string(),
  roleName: z.string(),
  branchId: z.string().uuid().nullable(),
  status: MembershipStatusSchema,
});
export type MyMembership = z.infer<typeof MyMembershipSchema>;

/** One entry of GET /institutions/mine. */
export const MyInstitutionSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  timezone: z.string(),
  memberships: z.array(MyMembershipSchema),
});
export type MyInstitution = z.infer<typeof MyInstitutionSchema>;

export const SwitchInstitutionRequestSchema = z.object({
  institutionId: z.string().uuid(),
});
export type SwitchInstitutionRequest = z.infer<
  typeof SwitchInstitutionRequestSchema
>;

export const BranchSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Branch = z.infer<typeof BranchSchema>;

export const CreateBranchRequestSchema = z.object({ name: NameSchema });
export type CreateBranchRequest = z.infer<typeof CreateBranchRequestSchema>;
export const UpdateBranchRequestSchema = CreateBranchRequestSchema;
export type UpdateBranchRequest = CreateBranchRequest;

/** Invites expire after 7 days (Module 1.3 plan). */
export const INVITE_TTL_SECONDS = 7 * 24 * 60 * 60;

export const CreateInviteRequestSchema = z.object({
  email: EmailSchema,
  roleId: z.string().uuid(),
  branchId: z.string().uuid().optional(),
});
export type CreateInviteRequest = z.infer<typeof CreateInviteRequestSchema>;

export const InviteStatusSchema = z.enum(["pending", "accepted", "expired"]);
export type InviteStatus = z.infer<typeof InviteStatusSchema>;

export const InviteSchema = z.object({
  id: z.string().uuid(),
  email: z.string(),
  roleId: z.string().uuid(),
  branchId: z.string().uuid().nullable(),
  status: InviteStatusSchema,
  expiresAt: z.string().datetime(),
  createdAt: z.string().datetime(),
});
export type Invite = z.infer<typeof InviteSchema>;

export const AcceptInviteRequestSchema = z.object({
  token: z.string().min(20).max(200),
});
export type AcceptInviteRequest = z.infer<typeof AcceptInviteRequestSchema>;

export const AcceptInviteResponseSchema = z.object({
  institutionId: z.string().uuid(),
  roleId: z.string().uuid(),
});
export type AcceptInviteResponse = z.infer<typeof AcceptInviteResponseSchema>;
