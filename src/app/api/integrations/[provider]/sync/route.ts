import { NextResponse } from "next/server";
import { requireOwnedWorkspace } from "@/lib/apiAuth";
import { ratelimit } from "@/lib/rateLimit";
import { ToolError } from "@/lib/integrations/toolRequest";
import { rescoreAfter, runDataSync } from "@/lib/support/sync";
import { SUPPORT_TOOL_NAMES, isSupportTool } from "@/lib/support/tools";
import { USAGE_TOOL_NAMES, isUsageTool } from "@/lib/usage/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** "Sync now" for the support and usage tools. */
export async function POST(req: Request, ctx: { params: Promise<{ provider: string }> }) {
    const { provider } = await ctx.params;
    if (!isSupportTool(provider) && !isUsageTool(provider)) return NextResponse.json({ ok: false, error: "Unknown tool" }, { status: 404 });

    const auth = await requireOwnedWorkspace(req);
    if (!auth.ok) return auth.response;

    const { success } = await ratelimit.limit(`tool-sync:${auth.workspaceId}`);
    if (!success) {
        return NextResponse.json({ ok: false, error: "Too many syncs. Try again in a minute." }, { status: 429 });
    }

    try {
        const result = await runDataSync(auth.workspaceId, provider);
        rescoreAfter(auth.workspaceId);
        return NextResponse.json({ ok: true, result });
    } catch (error) {
        if (error instanceof ToolError) {
            return NextResponse.json({ ok: false, error: error.message }, { status: 422 });
        }
        console.error(`[${provider}] sync failed:`, error);
        return NextResponse.json({ ok: false, error: `${{ ...SUPPORT_TOOL_NAMES, ...USAGE_TOOL_NAMES }[provider]} sync failed` }, { status: 500 });
    }
}
