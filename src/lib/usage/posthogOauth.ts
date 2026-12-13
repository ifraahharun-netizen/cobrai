/**
 * "Connect PostHog" with OAuth. Cobrai is a CIMD client: its client_id is the
 * URL of a metadata document it serves itself, so there is nothing to register
 * and no secret. PKCE protects the code exchange. This module never touches
 * the database.
 */
import { appBaseUrl } from "@/lib/integrations/appBaseUrl";
import { ToolError, toolFailed, toolRequest } from "@/lib/integrations/toolRequest";
import type { PosthogCredentials } from "@/lib/usage/tools";

/** Works for US and EU accounts; the token response says which region the account is in. */
export const POSTHOG_OAUTH = "https://oauth.posthog.com";
export const POSTHOG_SCOPES = ["query:read", "project:read"];
const METADATA_PATH = "/api/integrations/posthog/client-metadata";
const CALLBACK_PATH = "/api/integrations/posthog/callback";
// Only the live site leaves these out: preview builds serve a metadata document
// that local dev servers can use to test the whole flow.
const LIVE_ORIGIN = "https://cobrai.uk";
const DEV_CALLBACKS = [3000, 3100, 3101].map((port) => `http://localhost:${port}${CALLBACK_PATH}`);

const REGION_HOSTS = { "us.posthog.com": "us", "eu.posthog.com": "eu" } as const;

/** Refresh this long before expiry so a token never runs out mid-sync. */
export const POSTHOG_REFRESH_MARGIN_MS = 24 * 60 * 60 * 1000;

export type PosthogOauthCredentials = PosthogCredentials & {
    /** ISO time the access token (stored as apiKey) stops working. */
    expiresAt: string;
};

export function isOauthCredentials(credentials: PosthogCredentials): credentials is PosthogOauthCredentials {
    return typeof (credentials as Partial<PosthogOauthCredentials>).expiresAt === "string";
}

/** The metadata document PostHog fetches from Cobrai's client_id URL. */
export function posthogClientMetadata(origin: string) {
    const clientId = `${origin}${METADATA_PATH}`;
    return {
        client_id: clientId,
        client_name: "Cobrai",
        client_uri: origin,
        logo_uri: `${origin}/icon.png`,
        redirect_uris: [`${origin}${CALLBACK_PATH}`, ...(origin === LIVE_ORIGIN ? [] : DEV_CALLBACKS)],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        // The most any token for Cobrai can carry: reading usage, and the project's name.
        "com.posthog": { scopes: POSTHOG_SCOPES },
    };
}

/** Cobrai's client_id: the live metadata document, or another deployment's for local testing. */
export function posthogOauthConfig() {
    const base = appBaseUrl();
    return {
        clientId: process.env.POSTHOG_OAUTH_CLIENT_ID?.trim() || `${base}${METADATA_PATH}`,
        redirectUri: `${base}${CALLBACK_PATH}`,
    };
}

/** "https://eu.posthog.com" becomes "eu"; anything else null, since the token is sent there. */
export function posthogRegion(baseUrl: unknown): PosthogCredentials["region"] | null {
    if (typeof baseUrl !== "string") return null;
    try {
        const url = new URL(baseUrl);
        if (url.protocol !== "https:" || url.port || (url.pathname !== "/" && url.pathname !== "")) return null;
        return REGION_HOSTS[url.hostname as keyof typeof REGION_HOSTS] ?? null;
    } catch {
        return null;
    }
}

export type PosthogTokens = {
    accessToken: string;
    refreshToken: string | null;
    expiresAt: string;
    region: PosthogCredentials["region"];
    /** Projects the person limited access to; empty when they granted a whole organisation. */
    projectIds: string[];
    organizationIds: string[];
};

async function tokenRequest(params: Record<string, string>): Promise<PosthogTokens> {
    const { ok, status, data } = await toolRequest("PostHog", `${POSTHOG_OAUTH}/oauth/token/`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams(params).toString(),
    });
    if (!ok || typeof data?.access_token !== "string") {
        // Never log the body: it can hold tokens.
        console.error("[posthog] token request failed:", status, typeof data?.error === "string" ? data.error : "");
        if (params.grant_type === "refresh_token") {
            throw new ToolError("PostHog no longer accepts this connection. Disconnect and connect it again.");
        }
        throw new ToolError("PostHog didn't complete the connection.");
    }
    const region = posthogRegion(data.posthog_base_url);
    if (!region) throw new ToolError("PostHog didn't say which region your account is in.");
    const seconds = Number(data.expires_in);
    const ids = (value: unknown) => (Array.isArray(value) ? value.map(String).filter((id) => /^[\w-]{1,64}$/.test(id)) : []);
    return {
        accessToken: data.access_token,
        refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : null,
        // Unknown lifetime: treat it as an hour, so it's refreshed rather than trusted.
        expiresAt: new Date(Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000).toISOString(),
        region,
        projectIds: ids(data.scoped_teams),
        organizationIds: ids(data.scoped_organizations),
    };
}

export function exchangePosthogCode(code: string, codeVerifier: string) {
    const { clientId, redirectUri } = posthogOauthConfig();
    return tokenRequest({
        grant_type: "authorization_code",
        code,
        code_verifier: codeVerifier,
        client_id: clientId,
        redirect_uri: redirectUri,
    });
}

export function refreshPosthogToken(refreshToken: string) {
    return tokenRequest({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: posthogOauthConfig().clientId,
    });
}

/** Best effort: tells PostHog to forget the token when disconnecting. */
export async function revokePosthogToken(token: string) {
    try {
        await toolRequest("PostHog", `${POSTHOG_OAUTH}/oauth/revoke/`, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token, client_id: posthogOauthConfig().clientId }).toString(),
        });
    } catch {
        // Disconnecting in Cobrai still works.
    }
}

export type PosthogProject = { id: string; name: string };

async function posthogGet(region: PosthogCredentials["region"], token: string, path: string) {
    const host = region === "eu" ? "eu.posthog.com" : "us.posthog.com";
    const { ok, status, data } = await toolRequest("PostHog", `https://${host}${path}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    if (!ok) throw toolFailed("PostHog", status, "projects");
    return data ?? {};
}

function project(value: unknown): PosthogProject | null {
    const { id, name } = (value ?? {}) as { id?: unknown; name?: unknown };
    if ((typeof id !== "number" && typeof id !== "string") || !/^\d{1,12}$/.test(String(id))) return null;
    return { id: String(id), name: typeof name === "string" && name.trim() ? name.trim().slice(0, 100) : `Project ${id}` };
}

/** The projects this token can read, with their names. */
export async function posthogProjects(tokens: PosthogTokens): Promise<PosthogProject[]> {
    const { region, accessToken } = tokens;
    if (tokens.projectIds.length) {
        const out: PosthogProject[] = [];
        for (const id of tokens.projectIds.slice(0, 50)) {
            const found = project(await posthogGet(region, accessToken, `/api/projects/${encodeURIComponent(id)}/`));
            if (found) out.push(found);
        }
        return out;
    }
    const orgs = tokens.organizationIds.length ? tokens.organizationIds.slice(0, 10) : ["@current"];
    const out = new Map<string, PosthogProject>();
    for (const org of orgs) {
        const data = await posthogGet(region, accessToken, `/api/organizations/${encodeURIComponent(org)}/projects/`);
        for (const value of Array.isArray(data.results) ? data.results : []) {
            const found = project(value);
            if (found) out.set(found.id, found);
        }
    }
    return [...out.values()];
}
