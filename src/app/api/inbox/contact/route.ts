import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { AuthError, getWorkspaceFromRequest } from "@/lib/auth/getWorkspaceFromRequest";
import { ratelimit } from "@/lib/rateLimit";
import { isValidEmail } from "@/lib/inbox";
import { addContactToAccounts } from "@/lib/inboxAccounts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * "Add to accounts" in the Inbox: makes someone you're emailing an account.
 * Only for addresses already in the inbox, so it can't fill Accounts with
 * arbitrary rows.
 */
export async function POST(req: Request) {
    try {
        const { workspaceId } = await getWorkspaceFromRequest(req);
        const { success } = await ratelimit.limit(`inbox-contact:${workspaceId}`);
        if (!success) return NextResponse.json({ error: "Too many requests. Please try again shortly." }, { status: 429 });

        const raw = (await req.json().catch(() => null)) as Record<string, unknown> | null;
        const email = typeof raw?.email === "string" ? raw.email.trim().toLowerCase().slice(0, 254) : "";
        const name = typeof raw?.name === "string" ? raw.name : null;
        if (!isValidEmail(email)) return NextResponse.json({ error: "Invalid email address." }, { status: 400 });

        const known = await prisma.inboxMessage.findFirst({
            where: {
                workspaceId,
                OR: [
                    { fromEmail: { equals: email, mode: "insensitive" } },
                    { toEmail: { equals: email, mode: "insensitive" } },
                ],
            },
            select: { id: true },
        });
        if (!known) return NextResponse.json({ error: "That address isn't in your inbox." }, { status: 404 });

        const account = await addContactToAccounts(workspaceId, email, name);
        return NextResponse.json({ ok: true, account });
    } catch (error) {
        if (error instanceof AuthError) return NextResponse.json({ error: error.message }, { status: error.status });
        console.error("Inbox add to accounts failed", error);
        return NextResponse.json({ error: "Could not add this to your accounts." }, { status: 500 });
    }
}
