import crypto from "crypto";
import { NextResponse } from "next/server";
import { requireOwnedWorkspace } from "@/lib/apiAuth";
import { SALESFORCE_LOGIN } from "@/lib/salesforce/api";
import { createPkce, salesforceConfig, setSalesforceCookie } from "@/lib/salesforce/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Starts Salesforce OAuth (web server flow with PKCE); returns { url } to send the browser to. */
export async function GET(req: Request) {
    const auth = await requireOwnedWorkspace(req);
    if (!auth.ok) return auth.response;

    const config = salesforceConfig();
    if (!config) return NextResponse.json({ error: "Salesforce is not configured." }, { status: 500 });

    const state = crypto.randomUUID();
    const { codeVerifier, codeChallenge } = createPkce();
    const url = new URL(`${SALESFORCE_LOGIN}/services/oauth2/authorize`);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", config.clientId);
    url.searchParams.set("redirect_uri", config.redirectUri);
    // api: read accounts. refresh_token: keep syncing after the user leaves.
    url.searchParams.set("scope", "api refresh_token");
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");

    const response = NextResponse.json({ url: url.toString() });
    try {
        setSalesforceCookie(response, { uid: auth.user.firebaseUid, workspaceId: auth.workspaceId, state, codeVerifier });
    } catch (error) {
        // No TOKEN_ENC_KEY: the callback couldn't save the tokens either.
        console.error("[salesforce] could not start:", error);
        return NextResponse.json({ error: "Salesforce is not configured." }, { status: 500 });
    }
    return response;
}
