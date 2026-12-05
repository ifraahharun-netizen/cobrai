import crypto from "crypto";
import { NextResponse } from "next/server";
import { requireOwnedWorkspace } from "@/lib/apiAuth";
import { appBaseUrl } from "@/lib/integrations/riskAlerts";
import { intercomConfig, setIntercomCookie } from "@/lib/support/intercomOauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Starts Intercom OAuth; returns { url } to send the browser to. */
export async function GET(req: Request) {
    const auth = await requireOwnedWorkspace(req);
    if (!auth.ok) return auth.response;

    const config = intercomConfig();
    if (!config) return NextResponse.json({ error: "Intercom is not configured." }, { status: 500 });

    const state = crypto.randomUUID();
    const url = new URL("https://app.intercom.com/oauth");
    url.searchParams.set("client_id", config.clientId);
    url.searchParams.set("state", state);
    url.searchParams.set("redirect_uri", `${appBaseUrl()}/api/integrations/intercom/callback`);

    const response = NextResponse.json({ url: url.toString() });
    try {
        setIntercomCookie(response, { uid: auth.user.firebaseUid, workspaceId: auth.workspaceId, state });
    } catch (error) {
        console.error("[intercom] could not start:", error);
        return NextResponse.json({ error: "Intercom is not configured." }, { status: 500 });
    }
    return response;
}
