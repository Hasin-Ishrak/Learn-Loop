CREATE TABLE "invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"institution_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role_id" uuid NOT NULL,
	"branch_id" uuid,
	"token_hash" text,
	"invited_by" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invites_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "invites_email_lowercase" CHECK ("invites"."email" = lower("invites"."email"))
);
--> statement-breakpoint
ALTER TABLE "invites" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_institution_id_institutions_id_fk" FOREIGN KEY ("institution_id") REFERENCES "public"."institutions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_branch_fk" FOREIGN KEY ("branch_id","institution_id") REFERENCES "public"."branches"("id","institution_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invites_institution_created_idx" ON "invites" USING btree ("institution_id","created_at");--> statement-breakpoint
CREATE POLICY "roles_member_select" ON "roles" AS PERMISSIVE FOR SELECT TO public USING (nullif(current_setting('app.institution_id', true), '')::uuid IS NULL AND id IN (SELECT m.role_id FROM memberships m WHERE m.user_id = nullif(current_setting('app.user_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "invites_tenant_isolation" ON "invites" AS PERMISSIVE FOR ALL TO public USING (institution_id = nullif(current_setting('app.institution_id', true), '')::uuid) WITH CHECK (institution_id = nullif(current_setting('app.institution_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "invites_lookup_select" ON "invites" AS PERMISSIVE FOR SELECT TO public USING (token_hash = nullif(current_setting('app.lookup_hash', true), ''));--> statement-breakpoint
ALTER POLICY "institutions_member_select" ON "institutions" TO public USING (nullif(current_setting('app.institution_id', true), '')::uuid IS NULL AND id IN (SELECT m.institution_id FROM memberships m WHERE m.user_id = nullif(current_setting('app.user_id', true), '')::uuid));--> statement-breakpoint
ALTER POLICY "memberships_self_select" ON "memberships" TO public USING (nullif(current_setting('app.institution_id', true), '')::uuid IS NULL AND "memberships"."user_id" = nullif(current_setting('app.user_id', true), '')::uuid);