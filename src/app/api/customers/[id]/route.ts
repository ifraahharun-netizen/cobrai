import { NextResponse } from "next/server";
import { getDemoCustomerDetail } from "@/lib/demo/customerDetail";
import { getLiveCustomerDetail } from "@/lib/live/customerDetail";
import { getWorkspaceDataMode } from "@/lib/workspace/getWorkspaceDataMode";
import { AuthError, getWorkspaceFromRequest } from "@/lib/auth/getWorkspaceFromRequest";
import { paymentRequiredFromError } from "@/lib/billing/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
    req: Request,
    ctx: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await ctx.params;
        // By Firebase sign-in only, like the rest of the app.
        const { workspaceId } = await getWorkspaceFromRequest(req);
        const modeInfo = await getWorkspaceDataMode(workspaceId);

        if (modeInfo.mode === "live") {
            const customer = await getLiveCustomerDetail(
                workspaceId,
                id,
                modeInfo.workspaceTier
            );

            if (!customer) {
                return NextResponse.json(
                    { error: "Customer not found" },
                    { status: 404 }
                );
            }

            return NextResponse.json({
                ...customer,
                workspaceTier: modeInfo.workspaceTier,
                connectedIntegrations: modeInfo.connectedIntegrations,
                mode: "live",
            });
        }

        const customer = getDemoCustomerDetail(id);

        if (!customer) {
            return NextResponse.json(
                { error: "Customer not found" },
                { status: 404 }
            );
        }

        return NextResponse.json({
            ...customer,
            workspaceTier: modeInfo.workspaceTier,
            connectedIntegrations: modeInfo.connectedIntegrations,
            mode: "demo",
        });
    } catch (error: any) {
        const paymentRequired = paymentRequiredFromError(error);
        if (paymentRequired) return paymentRequired;

        if (error instanceof AuthError) {
            return NextResponse.json({ error: error.message }, { status: error.status });
        }

        console.error("GET /api/customers/[id] failed", error);

        const message = String(error?.message || "Failed to load customer");

        if (message === "Unauthorized") {
            return NextResponse.json(
                { error: "Unauthorized" },
                { status: 401 }
            );
        }

        if (message === "Workspace not found") {
            return NextResponse.json(
                { error: "Workspace not found" },
                { status: 404 }
            );
        }

        return NextResponse.json(
            { error: "Failed to load customer" },
            { status: 500 }
        );
    }
}