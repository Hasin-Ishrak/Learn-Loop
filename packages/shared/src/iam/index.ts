import { z } from "zod";

import { MembershipStatusSchema } from "../institutions/index.js";
import { PermissionKeySchema, SYSTEM_ROLES } from "../permissions/index.js";

/**
 * Members and custom roles (FR-1.6, spec 2.4, Module 1.4).
 */

export const MemberSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  fullName: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  roleId: z.string().uuid(),
  roleKey: z.string(),
  roleName: z.string(),
  branchId: z.string().uuid().nullable(),
  status: MembershipStatusSchema,
  roll: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type Member = z.infer<typeof MemberSchema>;

/**
 * PATCH /members/:id. Only `active` <-> `suspended` can be set here; invited
 * and pending-consent memberships move through their own flows.
 */
export const UpdateMemberRequestSchema = z
  .object({
    roleId: z.string().uuid().optional(),
    branchId: z.string().uuid().nullable().optional(),
    status: z.enum(["active", "suspended"]).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, {
    message: "Provide at least one of roleId, branchId, status",
  });
export type UpdateMemberRequest = z.infer<typeof UpdateMemberRequestSchema>;

const RESERVED_ROLE_KEYS = new Set<string>(SYSTEM_ROLES);

/** Custom role keys: lowercase slug, never a system role key. */
export const CustomRoleKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{1,49}$/, "must be a lowercase slug (a-z, 0-9, _)")
  .refine((key) => !RESERVED_ROLE_KEYS.has(key), {
    message: "is reserved for a system role",
  });

const RoleNameSchema = z.string().trim().min(1).max(200);

/** A permission set; duplicates are removed, order is not significant. */
export const PermissionSetSchema = z
  .array(PermissionKeySchema)
  .max(100)
  .transform((keys) => [...new Set(keys)].sort());

export const RoleSchema = z.object({
  id: z.string().uuid(),
  key: z.string(),
  name: z.string(),
  isSystem: z.boolean(),
  permissions: z.array(PermissionKeySchema),
  createdAt: z.string().datetime(),
});
export type Role = z.infer<typeof RoleSchema>;

export const CreateRoleRequestSchema = z
  .object({
    key: CustomRoleKeySchema,
    name: RoleNameSchema,
    permissions: PermissionSetSchema,
  })
  .strict();
export type CreateRoleRequest = z.infer<typeof CreateRoleRequestSchema>;

export const UpdateRoleRequestSchema = z
  .object({
    name: RoleNameSchema.optional(),
    permissions: PermissionSetSchema.optional(),
  })
  .strict()
  .refine((v) => v.name !== undefined || v.permissions !== undefined, {
    message: "Provide name or permissions",
  });
export type UpdateRoleRequest = z.infer<typeof UpdateRoleRequestSchema>;
