import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ratelimit } from "@/lib/rateLimit";
import { AuthError, getWorkspaceFromRequest } from "@/lib/auth/getWorkspaceFromRequest";
import { ClaudeNotConfiguredError, ClaudeRefusedError } from "@/lib/ai/claudeCustomerBehaviour";
import {
    AccountBriefRequestSchema,
    briefAccount,
    draftThreadReply,
    readThread,
    ThreadRequestSchema,
    triageInbox,
    TriageRequestSchema,
} from "@/lib/ai/claudeInbox";
import { claudeLimitResponse, recordClaudeUsage } from "@/lib/ai/claudeUsage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

// The same conversations get the same triage or summary for this long, without calling Claude again.
const CACHE_HOURS = 12;

const BodySchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("triage"), input: TriageRequestSchema }),
    z.object({ action: z.literal("summary"), input: ThreadRequestSchema }),
    z.object({ action: z.literal("account"), input: AccountBriefRequestSchema }),
    z.object({
        action: z.literal("draft"),
        input: ThreadRequestSchema,
        instruction: z.string().trim().max(500).optional(),
    }),
]);

/**
 * Claude in the inbox: sort conversations by urgency, summarise one, brief
 * you on the account, or write a reply. The page sends what it shows (validated here). Nothing is sent.
 */
export async function POST(req: Request) {
    try {
        const { workspaceId } = await getWorkspaceFromRequest(req);

        const parsed = BodySchema.safeParse(await req.json().catch(() => null));
        if (!parsed.success) {
            return NextResponse.json({ error: "Invalid request." }, { status: 400 });
        }
        const body = parsed.data;

        // Triage, summaries and account briefs are cached; a draft is always written fresh.
        const type =
            body.action === "draft"
                ? null
                : `inbox_${body.action}:${createHash("sha256").update(JSON.stringify(body.input)).digest("hex").slice(0, 32)}`;

        if (type) {
            const cached = await prisma.insightRun.findFirst({
                where: { workspaceId, type, createdAt: { gte: new Date(Date.now() - CACHE_HOURS * 3_600_000) } },
                orderBy: { createdAt: "desc" },
                select: { result: true },
            });
            if (cached) return NextResponse.json({ result: cached.result, cached: true });
        }

        const { success, reset } = await ratelimit.limit(`ai-inbox:${workspaceId}`);
        if (!success) {
            return NextResponse.json(
                { error: "Too many requests. Please try again shortly." },
                { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil((reset - Date.now()) / 1000))) } }
            );
        }

        const overLimit = await claudeLimitResponse(workspaceId);
        if (overLimit) return overLimit;

        let result: unknown;
        if (body.action === "triage") {
            result = await triageInbox(body.input);
            await recordClaudeUsage(workspaceId, "inbox_triage");
        } else if (body.action === "summary") {
            result = await readThread(body.input);
            await recordClaudeUsage(workspaceId, "inbox_summary");
        } else if (body.action === "account") {
            result = await briefAccount(body.input);
            await recordClaudeUsage(workspaceId, "inbox_account");
        } else {
            result = { body: await draftThreadReply(body.input, body.instruction || null) };
            await recordClaudeUsage(workspaceId, "inbox_draft");
        }

        if (type) {
            await prisma.insightRun
                .create({ data: { workspaceId, type, result: result as object } })
                .catch((error) => console.warn("[inbox-ai] could not cache the result:", error));
        }

        return NextResponse.json({ result, cached: false });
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
        console.error("Claude inbox request failed", error);
        return NextResponse.json({ error: "Claude couldn't do that right now. Please try again." }, { status: 500 });
    }
}
