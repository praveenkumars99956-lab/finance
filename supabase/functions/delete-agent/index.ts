// @ts-ignore Deno resolves this runtime type declaration, but some TypeScript
// language servers do not resolve jsr: specifiers used by Supabase Functions.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
// @ts-ignore Deno resolves this npm package at runtime, but some TypeScript
// language servers do not resolve npm: specifiers used by Supabase Functions.
import { withSupabase } from "npm:@supabase/server@^1";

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
        const loggedInEmail = String(ctx.jwtClaims?.email || "")
          .trim()
          .toLowerCase();
        const loggedInUserId = ctx.jwtClaims?.sub;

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
              message: "Only Admin can delete agents.",
            },
            403,
          );
        }

        const workspaceId =
          adminBinding.workspace_id || LEGACY_WORKSPACE_ID;

        let body: { agent_id?: unknown };
        try {
          body = await req.json();
        } catch {
          return jsonResponse(
            { success: false, message: "Invalid request data." },
            400,
          );
        }

        const agentRowId = String(body.agent_id || "").trim();
        if (!agentRowId) {
          return jsonResponse(
            { success: false, message: "Agent is required." },
            400,
          );
        }

        let agentQuery = ctx.supabaseAdmin
          .from("agents")
          .select("id, agent_id, full_name, auth_user_id, workspace_id")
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

        // Remove login artifacts before deleting the agent row. This avoids
        // orphaned auth users/role bindings and makes delete permanent.
        if (agent.auth_user_id) {
          const { data: authUserData } =
            await ctx.supabaseAdmin.auth.admin.getUserById(
              agent.auth_user_id,
            );
          const authEmail = String(
            authUserData?.user?.email || "",
          )
            .trim()
            .toLowerCase();

          if (authEmail) {
            await ctx.supabaseAdmin
              .from("role_bindings")
              .delete()
              .eq("email", authEmail);
          }

          await ctx.supabaseAdmin
            .from("profiles")
            .delete()
            .eq("id", agent.auth_user_id);

          const { error: authDeleteError } =
            await ctx.supabaseAdmin.auth.admin.deleteUser(
              agent.auth_user_id,
            );

          // If the auth user is already gone, continue with the agent row.
          if (
            authDeleteError &&
            !String(authDeleteError.message || "")
              .toLowerCase()
              .includes("not found")
          ) {
            return jsonResponse(
              {
                success: false,
                message:
                  authDeleteError.message ||
                  "Unable to delete the agent login account.",
              },
              400,
            );
          }
        }

        const { error: deleteError } = await ctx.supabaseAdmin
          .from("agents")
          .delete()
          .eq("id", agent.id);

        if (deleteError) {
          return jsonResponse(
            {
              success: false,
              message:
                deleteError.message || "Unable to delete agent.",
              details: deleteError.message,
            },
            400,
          );
        }

        // The agents delete trigger captures a recycle-bin snapshot. For an
        // explicit permanent delete request, remove that snapshot so the item
        // does not linger as restorable.
        await ctx.supabaseAdmin
          .from("finance_recycle_bin")
          .delete()
          .eq("entity_table", "agents")
          .eq("entity_id", String(agent.id));

        return jsonResponse({
          success: true,
          message: "Agent deleted successfully.",
          agent: { id: agent.id, agent_id: agent.agent_id },
        });
      } catch (error) {
        console.error("DELETE AGENT UNEXPECTED ERROR:", error);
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
