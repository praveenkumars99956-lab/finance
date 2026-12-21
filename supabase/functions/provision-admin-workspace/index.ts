// @ts-ignore Deno resolves this runtime type declaration, but some TypeScript
// language servers do not resolve jsr: specifiers used by Supabase Functions.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
// @ts-ignore Deno resolves this npm package at runtime, but some TypeScript
// language servers do not resolve npm: specifiers used by Supabase Functions.
import { withSupabase } from "npm:@supabase/server@^1";

export default {
  fetch: withSupabase(
    { auth: "user" },
    async (
      req: Request,
      ctx: {
        jwtClaims?: { sub?: string; email?: string; email_verified?: boolean; phone?: string };
        supabase: any;
        supabaseAdmin: any;
      },
    ) => {
      const headers = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers":
          "authorization, x-client-info, apikey, content-type",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Content-Type": "application/json",
      };

      const respond = (body: Record<string, unknown>, status = 200) =>
        new Response(JSON.stringify(body), { status, headers });

      if (req.method === "OPTIONS") {
        return new Response("ok", { headers });
      }

      if (req.method !== "POST") {
        return respond({ success: false, message: "Only POST is allowed." }, 405);
      }

      const userId = String(ctx.jwtClaims?.sub || "").trim();
      const authEmail = String(ctx.jwtClaims?.email || "").trim().toLowerCase();
      const authPhone = String(ctx.jwtClaims?.phone || "").trim();
      const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

      let body: Record<string, unknown>;
      try {
        body = await req.json();
      } catch {
        return respond({ success: false, message: "Invalid request data." }, 400);
      }

      const fullName = String(body.full_name || "").trim();
      const workspaceName = String(body.workspace_name || "").trim();
      const mobile = String(body.mobile || authPhone || "").replace(/[\s-]/g, "").trim();
      const contactEmail = String(body.contact_email || authEmail || "").trim().toLowerCase();
      const email = emailPattern.test(authEmail) ? authEmail : (emailPattern.test(contactEmail) ? contactEmail : "");

      if (!userId || !email) {
        return respond({ success: false, message: "A verified login is required." }, 401);
      }

      if (!fullName || !workspaceName) {
        return respond({ success: false, message: "Admin name and workspace name are required." }, 400);
      }

      if (mobile && !/^\+?[0-9]{10,15}$/.test(mobile)) {
        return respond({ success: false, message: "Enter a valid mobile number." }, 400);
      }

      try {
        // Idempotent: if this verified user already has an admin workspace, return it.
        const { data: existingBinding } = await ctx.supabaseAdmin
          .from("role_bindings")
          .select("workspace_id, role, active")
          .eq("email", email)
          .eq("role", "admin")
          .eq("active", true)
          .maybeSingle();

        const { data: existingProfile } = await ctx.supabaseAdmin
          .from("profiles")
          .select("id, workspace_id, role")
          .eq("id", userId)
          .maybeSingle();

        const existingWorkspaceId =
          existingBinding?.workspace_id || existingProfile?.workspace_id || null;

        if (existingWorkspaceId && existingProfile?.role === "admin") {
          // Ensure binding exists for this real email (self-heal).
          await ctx.supabaseAdmin.from("role_bindings").upsert({
            email,
            role: "admin",
            workspace_id: existingWorkspaceId,
            active: true,
            note: "Google-verified admin",
          }, { onConflict: "email" });

          return respond({
            success: true,
            message: "Admin workspace already exists.",
            workspace_id: existingWorkspaceId,
            login_email: email,
            already_exists: true,
          });
        }

        const workspaceId = crypto.randomUUID();

        const { error: workspaceError } = await ctx.supabaseAdmin
          .from("workspaces")
          .insert({
            id: workspaceId,
            name: workspaceName,
            owner_user_id: userId,
          });

        if (workspaceError) {
          throw new Error(workspaceError.message || "Unable to create the admin workspace.");
        }

        const profilePayload: Record<string, unknown> = {
          id: userId,
          full_name: fullName,
          role: "admin",
          workspace_id: workspaceId,
        };
        // Mobile/contact_email columns may not exist yet on older schemas; retry without them.
        let { error: profileError } = await ctx.supabaseAdmin
          .from("profiles")
          .upsert({ ...profilePayload, mobile, contact_email: email }, { onConflict: "id" });
        if (profileError && /mobile|contact_email/i.test(profileError.message || "")) {
          ({ error: profileError } = await ctx.supabaseAdmin
            .from("profiles")
            .upsert(profilePayload, { onConflict: "id" }));
        }
        if (profileError) {
          throw new Error(profileError.message || "Unable to create the admin profile.");
        }

        const { error: bindingError } = await ctx.supabaseAdmin
          .from("role_bindings")
          .upsert({
            email,
            role: "admin",
            workspace_id: workspaceId,
            active: true,
            note: "Google-verified admin",
          }, { onConflict: "email" });

        if (bindingError) {
          throw new Error(bindingError.message || "Unable to create the admin access binding.");
        }

        const { error: settingsError } = await ctx.supabaseAdmin
          .from("app_settings")
          .insert({
            workspace_id: workspaceId,
            business_name: workspaceName,
            currency_symbol: "₹",
            default_interest_rate: 0,
            overdue_grace_days: 0,
            require_gps: true,
            require_collection_proof: true,
            updated_at: new Date().toISOString(),
          });

        if (settingsError) {
          throw new Error(settingsError.message || "Unable to initialize workspace settings.");
        }

        // Store mobile on auth metadata too (best-effort).
        await ctx.supabaseAdmin.auth.admin.updateUserById(userId, {
          user_metadata: {
            full_name: fullName,
            role: "admin",
            contact_email: email,
            mobile,
            workspace_id: workspaceId,
            auth_provider: "google",
          },
        }).catch(() => null);

        return respond({
          success: true,
          message: "Admin workspace created.",
          workspace_id: workspaceId,
          login_email: email,
        });
      } catch (error) {
        console.error("Provision admin workspace failed:", error);
        return respond({
          success: false,
          message: error instanceof Error ? error.message : "Unable to create the admin workspace.",
        }, 500);
      }
    },
  ),
};
