import crypto from "crypto";
import { NextResponse } from "next/server";
import { requireOwnedWorkspace } from "@/lib/apiAuth";
import { connectWithForm, formField } from "@/lib/integrations/connectWithForm";
import { createPkce } from "@/lib/integrations/oauthCookie";
import { POSTHOG_OAUTH, POSTHOG_SCOPES, posthogOauthConfig } from "@/lib/usage/posthogOauth";
import { POSTHOG_COOKIE } from "@/lib/usage/posthogConnect";
import { checkPosthog, isUsageRegion } from "@/lib/usage/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Starts "Connect PostHog" (OAuth with PKCE); returns { url } to send the browser to. */
export async function GET(req: Request) {
    const auth = await requireOwnedWorkspace(req);
    if (!auth.ok) return auth.response;

    const { clientId, redirectUri } = posthogOauthConfig();
    const state = crypto.randomUUID();
    const { codeVerifier, codeChallenge } = createPkce();
    const url = new URL(`${POSTHOG_OAUTH}/oauth/authorize/`);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("scope", POSTHOG_SCOPES.join(" "));
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");

    const response = NextResponse.json({ url: url.toString() });
    try {
        POSTHOG_COOKIE.set(response, { uid: auth.user.firebaseUid, workspaceId: auth.workspaceId, state, codeVerifier });
    } catch (error) {
        // No TOKEN_ENC_KEY: the callback couldn't save the tokens either.
        console.error("[posthog] could not start:", error);
        return NextResponse.json({ error: "PostHog is not configured." }, { status: 500 });
    }
    return response;
}

/** Connects with a personal API key instead (no longer shown on the page; kept for anyone who prefers it). */
export function POST(req: Request) {
    return connectWithForm(req, {
        provider: "posthog",
        name: "PostHog",
        parse: (body) => {
            const { region } = body;
            const projectId = formField(body.projectId);
            const apiKey = formField(body.apiKey);
            if (!isUsageRegion("posthog", region)) return "Choose your PostHog region.";
            if (!/^\d{1,12}$/.test(projectId)) return "Enter your project ID. It's a number.";
            // Project API keys (phc_) can only send events, not read them.
            if (apiKey.startsWith("phc_")) return "That's a project API key. Create a personal API key (it starts phx_).";
            if (!/^phx_[A-Za-z0-9_-]{10,200}$/.test(apiKey)) return "Enter your personal API key. It starts phx_.";
            return { region, projectId, apiKey };
        },
        check: checkPosthog,
        accountName: (c) => `Project ${c.projectId}`,
    });
}
