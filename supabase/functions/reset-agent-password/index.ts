// @ts-ignore Deno resolves this runtime type declaration, but some TypeScript
// language servers do not resolve npm: specifiers used by Supabase Functions.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
// @ts-ignore Deno resolves this npm package at runtime, but some TypeScript
// language servers do not resolve npm: specifiers used by Supabase Functions.
import { withSupabase } from "npm:@supabase/server@^1";
import { createPhoneAuthEmail } from "../_shared/tenantAuthEmail.ts";

const LEGACY_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";

export default {
  fetch: withSupabase(
    { auth: "user" },
    async (
      req: Request,
      ctx: {
        jwtClaims?: { sub?: string; email?: string };
        supabaseAdmin: any;
      },
    ) => {
      if (req.method === "OPTIONS") {
        return new Response("ok", {
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers":
              "authorization, x-client-info, apikey, content-type",
            "Access-Control-Allow-Methods": "POST, OPTIONS",
          },
        });
      }

      const jsonResponse = (
        body: Record<string, unknown>,
        status = 200,
      ) =>
        new Response(JSON.stringify(body), {
          status,
          headers: {
            "Content-Type": "application/json",
            "Access-Control-Allow-Origin": "*",
          },
        });

      if (req.method !== "POST") {
        return jsonResponse(
          { success: false, message: "Only POST is allowed." },
          405,
        );
      }

      try {
        const loggedInUserId = ctx.jwtClaims?.sub;
        const loggedInEmail = String(ctx.jwtClaims?.email || "")
          .trim()
          .toLowerCase();

        if (!loggedInUserId || !loggedInEmail) {
          return jsonResponse(
            { success: false, message: "Login required." },
            401,
          );
        }

        const { data: adminBinding, error: adminBindingError } =
          await ctx.supabaseAdmin
            .from("role_bindings")
            .select("role, workspace_id, active")
            .eq("email", loggedInEmail)
            .eq("active", true)
            .maybeSingle();

        if (adminBindingError) {
          return jsonResponse(
            {
              success: false,
              message: "Unable to verify Admin access.",
              details: adminBindingError.message,
            },
            403,
          );
        }

        if (
          !adminBinding ||
          String(adminBinding.role).toLowerCase() !== "admin"
        ) {
          return jsonResponse(
            {
              success: false,
              message: "Only Admin can reset agent passwords.",
            },
            403,
          );
        }

        const workspaceId =
          adminBinding.workspace_id || LEGACY_WORKSPACE_ID;

        let body: { agent_id?: unknown; password?: unknown };
        try {
          body = await req.json();
        } catch {
          return jsonResponse(
            { success: false, message: "Invalid request data." },
            400,
          );
        }

        const agentRowId = String(body.agent_id || "").trim();
        const password = String(body.password || "");

        if (!agentRowId) {
          return jsonResponse(
            { success: false, message: "Agent is required." },
            400,
          );
        }

        if (password.length < 6) {
          return jsonResponse(
            {
              success: false,
              message: "Password must contain at least 6 characters.",
            },
            400,
          );
        }

        let agentQuery = ctx.supabaseAdmin
          .from("agents")
          .select(
            "id, agent_id, phone, auth_user_id, full_name, workspace_id",
          )
          .eq("id", agentRowId);

        agentQuery =
          workspaceId === LEGACY_WORKSPACE_ID
            ? agentQuery.or(
                `workspace_id.eq.${workspaceId},workspace_id.is.null`,
              )
            : agentQuery.eq("workspace_id", workspaceId);

        const { data: agent, error: agentError } =
          await agentQuery.maybeSingle();

        if (agentError) {
          return jsonResponse(
            {
              success: false,
              message: "Unable to load agent.",
              details: agentError.message,
            },
            500,
          );
        }

        if (!agent) {
          return jsonResponse(
            { success: false, message: "Agent not found." },
            404,
          );
        }

        let loginCreated = false;
        let loginEmail = "";

        if (agent.auth_user_id) {
          const { error: updateError } =
            await ctx.supabaseAdmin.auth.admin.updateUserById(
              agent.auth_user_id,
              { password },
            );

          if (updateError) {
            console.error("RESET AGENT PASSWORD ERROR:", updateError);
            return jsonResponse(
              {
                success: false,
                message:
                  updateError.message ||
                  "Unable to reset agent password.",
              },
              400,
            );
          }
        } else {
          // Legacy agents may exist without a login. Create one from the
          // mandatory phone number so Reset Password works for every agent.
          const digits = String(agent.phone || "").replace(/\D/g, "");

          if (digits.length !== 10) {
            return jsonResponse(
              {
                success: false,
                message:
                  "A valid 10-digit phone number is required to create this agent's login.",
              },
              400,
            );
          }

          try {
            loginEmail = createPhoneAuthEmail(
              agent.phone,
              agent.agent_id,
              workspaceId,
            );
          } catch (error) {
            return jsonResponse(
              {
                success: false,
                message:
                  error instanceof Error
                    ? error.message
                    : "Unable to derive the agent login email.",
              },
              400,
            );
          }

          const { data: authData, error: authError } =
            await ctx.supabaseAdmin.auth.admin.createUser({
              email: loginEmail,
              password,
              email_confirm: true,
              user_metadata: {
                full_name: agent.full_name,
                role: "agent",
                contact_email: null,
                workspace_id: workspaceId,
              },
            });

          if (authError) {
            console.error("CREATE AGENT LOGIN ERROR:", authError);
            return jsonResponse(
              {
                success: false,
                message:
                  authError.message ||
                  "Unable to create the agent login account.",
              },
              400,
            );
          }

          const newAuthUserId = authData?.user?.id;

          if (!newAuthUserId) {
            return jsonResponse(
              {
                success: false,
                message:
                  "Agent login account was not created correctly.",
              },
              500,
            );
          }

          const { error: profileError } = await ctx.supabaseAdmin
            .from("profiles")
            .upsert(
              {
                id: newAuthUserId,
                full_name: agent.full_name,
                role: "agent",
                workspace_id: workspaceId,
              },
              { onConflict: "id" },
            );

          if (profileError) {
            await ctx.supabaseAdmin.auth.admin.deleteUser(
              newAuthUserId,
            );
            return jsonResponse(
              {
                success: false,
                message: "Unable to create the agent profile.",
                details: profileError.message,
              },
              500,
            );
          }

          const { error: bindingError } = await ctx.supabaseAdmin
            .from("role_bindings")
            .upsert(
              {
                email: loginEmail.toLowerCase(),
                role: "agent",
                workspace_id: workspaceId,
                active: true,
                note: "Created from agent reset-password action",
              },
              { onConflict: "email" },
            );

          if (bindingError) {
            await ctx.supabaseAdmin.auth.admin.deleteUser(
              newAuthUserId,
            );
            return jsonResponse(
              {
                success: false,
                message: "Unable to create the agent access binding.",
                details: bindingError.message,
              },
              500,
            );
          }

          const { error: linkError } = await ctx.supabaseAdmin
            .from("agents")
            .update({
              auth_user_id: newAuthUserId,
              updated_at: new Date().toISOString(),
            })
            .eq("id", agent.id);

          if (linkError) {
            await ctx.supabaseAdmin.auth.admin.deleteUser(
              newAuthUserId,
            );
            return jsonResponse(
              {
                success: false,
                message: "Unable to link the login to this agent.",
                details: linkError.message,
              },
              500,
            );
          }

          loginCreated = true;
        }

        return jsonResponse({
          success: true,
          login_created: loginCreated,
          login_email: loginCreated ? loginEmail : undefined,
          message: loginCreated
            ? "Agent login created and password set successfully."
            : "Agent password reset successfully.",
          agent: {
            id: agent.id,
            full_name: agent.full_name,
          },
        });
      } catch (error) {
        console.error("RESET AGENT PASSWORD UNEXPECTED ERROR:", error);
        return jsonResponse(
          {
            success: false,
            message:
              error instanceof Error
                ? error.message
                : "Unexpected server error.",
          },
          500,
        );
      }
    },
  ),
};
