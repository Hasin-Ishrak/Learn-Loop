-- Module 1.3: invites is a tenant table, so RLS is forced like the tables in
-- 0003 (drizzle-kit cannot express FORCE). See docs/adr/0009 and 0013.
ALTER TABLE invites FORCE ROW LEVEL SECURITY;
