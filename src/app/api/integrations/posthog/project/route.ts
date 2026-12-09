import { NextResponse } from "next/server";
import { requireOwnedWorkspace } from "@/lib/apiAuth";
import { rescoreAfter } from "@/lib/support/sync";
import { choosePosthogProject } from "@/lib/usage/posthogConnect";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The first sync runs after the reply.
export const maxDuration = 300;

/** Picks which granted PostHog project Cobrai reads, when there was more than one. */
export async function POST(req: Request) {
    const auth = await requireOwnedWorkspace(req);
    if (!auth.ok) return auth.response;

    const body = (await req.json().catch(() => null)) as { projectId?: unknown } | null;
    const projectId = typeof body?.projectId === "string" ? body.projectId : "";
    try {
        if (!(await choosePosthogProject(auth.workspaceId, projectId))) {
            return NextResponse.json({ ok: false, error: "Choose one of the projects listed." }, { status: 400 });
        }
        rescoreAfter(auth.workspaceId, "posthog");
        return NextResponse.json({ ok: true });
    } catch (error) {
        console.error("[posthog] choosing a project failed:", error);
        return NextResponse.json({ ok: false, error: "Couldn't save that project. Try again." }, { status: 500 });
    }
}
