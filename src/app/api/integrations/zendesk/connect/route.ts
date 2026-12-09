import crypto from "crypto";
import { NextResponse } from "next/server";
import { requireOwnedWorkspace } from "@/lib/apiAuth";
import { connectWithForm, formField } from "@/lib/integrations/connectWithForm";
import { createPkce } from "@/lib/integrations/oauthCookie";
import { ZENDESK_COOKIE } from "@/lib/support/zendeskConnect";
import { zendeskAuthorizeUrl, zendeskOauthConfig } from "@/lib/support/zendeskOauth";
import { checkZendesk, parseZendeskSubdomain } from "@/lib/support/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Starts "Connect Zendesk" (OAuth with PKCE) for ?subdomain=; returns { url } to send the browser to. */
export async function GET(req: Request) {
    const auth = await requireOwnedWorkspace(req);
    if (!auth.ok) return auth.response;

    const config = zendeskOauthConfig();
    if (!config) return NextResponse.json({ error: "Zendesk sign-in isn't available yet." }, { status: 404 });
    const subdomain = parseZendeskSubdomain(new URL(req.url).searchParams.get("subdomain"));
    if (!subdomain) return NextResponse.json({ error: "Enter your Zendesk address, like acme.zendesk.com." }, { status: 400 });

    const state = crypto.randomUUID();
    const { codeVerifier, codeChallenge } = createPkce();
    const response = NextResponse.json({
        url: zendeskAuthorizeUrl(subdomain, config.clientId, config.redirectUri, state, codeChallenge),
    });
    try {
        ZENDESK_COOKIE.set(response, { uid: auth.user.firebaseUid, workspaceId: auth.workspaceId, state, codeVerifier, extra: subdomain });
    } catch (error) {
        console.error("[zendesk] could not start:", error);
        return NextResponse.json({ error: "Zendesk is not configured." }, { status: 500 });
    }
    return response;
}

/** Connects with the customer's own OAuth client (identifier and secret). */
export function POST(req: Request) {
    return connectWithForm(req, {
        provider: "zendesk",
        name: "Zendesk",
        parse: (body) => {
            const subdomain = parseZendeskSubdomain(body.subdomain);
            const clientId = formField(body.clientId);
            const clientSecret = formField(body.clientSecret);
            if (!subdomain) return "Enter your Zendesk address, like acme.zendesk.com.";
            if (!clientId || !clientSecret) return "Enter the identifier and secret.";
            return { subdomain, clientId, clientSecret };
        },
        check: checkZendesk,
        accountName: (c) => `${c.subdomain}.zendesk.com`,
    });
}
