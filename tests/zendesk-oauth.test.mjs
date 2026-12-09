// "Connect Zendesk" with OAuth: the sign-in link, the token exchange and
// refresh, and revoking. Run: npm run test:metrics. fetch is a fake.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({
    resolve(specifier, context, next) {
        if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
        return next(specifier, context);
    },
});
process.env.NEXT_PUBLIC_APP_URL = "https://cobrai.uk";
const zd = await import("../src/lib/support/zendeskOauth.ts");

let calls, handler;
const realFetch = globalThis.fetch;
beforeEach(() => {
    process.env.ZENDESK_CLIENT_ID = "zdg-cobrai";
    process.env.ZENDESK_CLIENT_SECRET = "SECRET";
    calls = [];
    globalThis.fetch = async (u, init) => { const url = new URL(u); calls.push({ url, init }); return handler(url, init); };
});
afterEach(() => { globalThis.fetch = realFetch; });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("config: off until both the identifier and secret are set", () => {
    assert.deepEqual(zd.zendeskOauthConfig(), { clientId: "zdg-cobrai", clientSecret: "SECRET", redirectUri: "https://cobrai.uk/api/integrations/zendesk/callback" });
    delete process.env.ZENDESK_CLIENT_SECRET;
    assert.equal(zd.zendeskOauthConfig(), null);
});

test("sign-in link: the customer's own Zendesk, read-only scopes, PKCE", () => {
    const url = new URL(zd.zendeskAuthorizeUrl("acme", "zdg-cobrai", "https://cobrai.uk/api/integrations/zendesk/callback", "STATE", "CHALLENGE"));
    assert.equal(url.origin + url.pathname, "https://acme.zendesk.com/oauth/authorizations/new");
    assert.equal(url.searchParams.get("response_type"), "code");
    assert.equal(url.searchParams.get("scope"), "tickets:read users:read");
    assert.equal(url.searchParams.get("state"), "STATE");
    assert.equal(url.searchParams.get("code_challenge"), "CHALLENGE");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
});

test("code exchange: JSON body with secret and verifier; 48-hour token saved with its address", async () => {
    handler = () => json({ access_token: "AT", refresh_token: "RT", expires_in: 172800 }, 201);
    const tokens = await zd.exchangeZendeskCode("acme", "CODE", "VERIFIER");
    assert.equal(calls[0].url.href, "https://acme.zendesk.com/oauth/tokens");
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.grant_type, "authorization_code");
    assert.equal(body.code_verifier, "VERIFIER");
    assert.equal(body.client_secret, "SECRET");
    assert.equal(body.redirect_uri, "https://cobrai.uk/api/integrations/zendesk/callback");
    assert.equal(body.expires_in, 172800);
    assert.equal(body.refresh_token_expires_in, 7776000);
    assert.equal(tokens.credentials.subdomain, "acme");
    assert.equal(tokens.credentials.accessToken, "AT");
    assert.equal(tokens.refreshToken, "RT");
    assert.ok(Math.abs(new Date(tokens.credentials.expiresAt).getTime() - (Date.now() + 172800_000)) < 5000);
});

test("refresh: sends the refresh token; a refusal says to reconnect, without the token", async () => {
    handler = () => json({ access_token: "AT2", refresh_token: "RT2", expires_in: 1800 }, 201);
    const tokens = await zd.refreshZendeskToken("acme", "RT");
    assert.equal(JSON.parse(calls[0].init.body).refresh_token, "RT");
    assert.equal(tokens.refreshToken, "RT2");

    handler = () => json({ error: "invalid_grant", access_token: "LEAK" }, 400);
    await assert.rejects(zd.refreshZendeskToken("acme", "RT"), (e) => /connect it again/.test(e.message) && !e.message.includes("LEAK"));
    await assert.rejects(zd.exchangeZendeskCode("acme", "C", "V"), /didn't complete/);
});

test("revoke: deletes the current token, and never throws", async () => {
    handler = () => new Response(null, { status: 204 });
    await zd.revokeZendeskToken({ subdomain: "acme", accessToken: "AT", expiresAt: "" });
    assert.equal(calls[0].url.href, "https://acme.zendesk.com/api/v2/oauth/tokens/current");
    assert.equal(calls[0].init.method, "DELETE");
    handler = () => { throw new Error("offline"); };
    await zd.revokeZendeskToken({ subdomain: "acme", accessToken: "AT", expiresAt: "" });
});
