-- Module 1.1 (FR-1.10): seed + forced RLS + read-only permission catalog.
-- drizzle-kit cannot express FORCE ROW LEVEL SECURITY, REVOKE or data seeds,
-- so they live in this custom migration. See docs/adr/0009.
--
-- 1) Seed. Generated from ROLE_PERMISSIONS in @learnloop/shared; an
--    integration test fails if the database drifts from that mapping.
--    Runs BEFORE FORCE, while the owner still bypasses RLS on its tables.
--    Idempotent (ON CONFLICT DO NOTHING). Changing the mapping later means a
--    NEW migration; never edit this one.
INSERT INTO permissions (key) VALUES
  ('course:manage'),
  ('content:upload'),
  ('content:view'),
  ('submission:create'),
  ('submission:grade'),
  ('grade:publish'),
  ('grade:view'),
  ('exam:manage'),
  ('exam:take'),
  ('attendance:mark'),
  ('attendance:view'),
  ('fee:manage'),
  ('fee:view'),
  ('ai:tutor'),
  ('user:invite'),
  ('audit:read'),
  ('institution:manage'),
  ('member:manage'),
  ('role:manage')
ON CONFLICT (key) DO NOTHING;
--> statement-breakpoint
INSERT INTO roles (institution_id, key, name, is_system) VALUES
  (NULL, 'owner', 'Institution Owner', true),
  (NULL, 'admin', 'Admin / Principal', true),
  (NULL, 'teacher', 'Teacher', true),
  (NULL, 'teaching_assistant', 'Teaching Assistant', true),
  (NULL, 'student', 'Student', true),
  (NULL, 'parent', 'Parent / Guardian', true),
  (NULL, 'accountant', 'Accountant', true)
ON CONFLICT ON CONSTRAINT roles_institution_key_key DO NOTHING;
--> statement-breakpoint
INSERT INTO role_permissions (role_id, permission_key, institution_id)
SELECT r.id, v.permission_key, NULL
FROM (VALUES
    ('owner', 'course:manage'),
    ('owner', 'content:upload'),
    ('owner', 'content:view'),
    ('owner', 'grade:publish'),
    ('owner', 'grade:view'),
    ('owner', 'exam:manage'),
    ('owner', 'attendance:view'),
    ('owner', 'fee:manage'),
    ('owner', 'fee:view'),
    ('owner', 'user:invite'),
    ('owner', 'audit:read'),
    ('owner', 'institution:manage'),
    ('owner', 'member:manage'),
    ('owner', 'role:manage'),
    ('admin', 'course:manage'),
    ('admin', 'content:upload'),
    ('admin', 'content:view'),
    ('admin', 'submission:grade'),
    ('admin', 'grade:publish'),
    ('admin', 'grade:view'),
    ('admin', 'exam:manage'),
    ('admin', 'attendance:mark'),
    ('admin', 'attendance:view'),
    ('admin', 'fee:manage'),
    ('admin', 'fee:view'),
    ('admin', 'user:invite'),
    ('admin', 'audit:read'),
    ('admin', 'institution:manage'),
    ('admin', 'member:manage'),
    ('admin', 'role:manage'),
    ('teacher', 'course:manage'),
    ('teacher', 'content:upload'),
    ('teacher', 'content:view'),
    ('teacher', 'submission:grade'),
    ('teacher', 'grade:publish'),
    ('teacher', 'grade:view'),
    ('teacher', 'exam:manage'),
    ('teacher', 'attendance:mark'),
    ('teacher', 'attendance:view'),
    ('teacher', 'ai:tutor'),
    ('teacher', 'user:invite'),
    ('teaching_assistant', 'content:upload'),
    ('teaching_assistant', 'content:view'),
    ('teaching_assistant', 'submission:grade'),
    ('teaching_assistant', 'grade:view'),
    ('teaching_assistant', 'attendance:mark'),
    ('teaching_assistant', 'attendance:view'),
    ('teaching_assistant', 'ai:tutor'),
    ('student', 'content:view'),
    ('student', 'submission:create'),
    ('student', 'grade:view'),
    ('student', 'exam:take'),
    ('student', 'attendance:mark'),
    ('student', 'attendance:view'),
    ('student', 'fee:view'),
    ('student', 'ai:tutor'),
    ('parent', 'grade:view'),
    ('parent', 'attendance:view'),
    ('parent', 'fee:view'),
    ('accountant', 'fee:manage'),
    ('accountant', 'fee:view')
) AS v(role_key, permission_key)
JOIN roles r ON r.institution_id IS NULL AND r.key = v.role_key
ON CONFLICT (role_id, permission_key) DO NOTHING;
--> statement-breakpoint
-- 2) FORCE RLS: policies apply to the table owner too, not only learnloop_app.
ALTER TABLE institutions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE branches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE roles FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE memberships FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- 3) The permission catalog is changed by migrations only. Default privileges
--    granted learnloop_app DML on it; keep SELECT only.
REVOKE INSERT, UPDATE, DELETE ON permissions FROM learnloop_app;
