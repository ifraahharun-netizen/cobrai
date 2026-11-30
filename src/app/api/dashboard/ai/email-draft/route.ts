import { NextResponse } from "next/server";
import { getWorkspaceFromRequest } from "@/lib/auth/getWorkspaceFromRequest";
import { AuthError } from "@/lib/auth/errors";
import { ratelimit } from "@/lib/rateLimit";
import { ClaudeNotConfiguredError, ClaudeRefusedError } from "@/lib/ai/claudeCustomerBehaviour";
import { draftRetentionEmail, EmailDraftRequestSchema } from "@/lib/ai/claudeEmailDraft";
import { claudeLimitResponse, recordClaudeUsage } from "@/lib/ai/claudeUsage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Claude writes or rewrites a retention email. Nothing is sent or saved. */
export async function POST(req: Request) {
    try {
        const { workspaceId } = await getWorkspaceFromRequest(req);

        const { success, reset } = await ratelimit.limit(`ai-email-draft:${workspaceId}`);
        if (!success) {
            return NextResponse.json(
                { error: "Too many requests. Please try again shortly." },
                {
                    status: 429,
                    headers: { "Retry-After": String(Math.max(1, Math.ceil((reset - Date.now()) / 1000))) },
                }
            );
        }

        const parsed = EmailDraftRequestSchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) {
            return NextResponse.json({ error: "Tell Claude what to write (up to 500 characters)." }, { status: 400 });
        }

        const overLimit = await claudeLimitResponse(workspaceId);
        if (overLimit) return overLimit;

        const draft = await draftRetentionEmail(parsed.data);
        await recordClaudeUsage(workspaceId, "email_draft");

        return NextResponse.json(draft);
    } catch (error) {
        if (error instanceof AuthError) {
            return NextResponse.json({ error: error.message }, { status: error.status });
        }
        if (error instanceof ClaudeNotConfiguredError) {
            return NextResponse.json({ error: error.message }, { status: 503 });
        }
        if (error instanceof ClaudeRefusedError) {
            return NextResponse.json({ error: error.message }, { status: 422 });
        }

        console.error("Claude email draft failed", error);
        return NextResponse.json({ error: "Claude could not write that right now. Please try again." }, { status: 500 });
    }
}
