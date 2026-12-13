// "Connect PostHog" with OAuth: the metadata document, the token exchange,
// which hosts get the token, and how projects are found. Run: npm run
// test:metrics. fetch is a fake.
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
delete process.env.POSTHOG_OAUTH_CLIENT_ID;
const ph = await import("../src/lib/usage/posthogOauth.ts");

let calls, handler;
const realFetch = globalThis.fetch;
beforeEach(() => {
    calls = [];
    globalThis.fetch = async (u, init) => { const url = new URL(u); calls.push({ url, init }); return handler(url, init); };
});
afterEach(() => { globalThis.fetch = realFetch; });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("metadata: client_id is its own address; only non-live builds allow localhost callbacks", () => {
    const live = ph.posthogClientMetadata("https://cobrai.uk");
    assert.equal(live.client_id, "https://cobrai.uk/api/integrations/posthog/client-metadata");
    assert.deepEqual(live.redirect_uris, ["https://cobrai.uk/api/integrations/posthog/callback"]);
    assert.equal(live.token_endpoint_auth_method, "none");
    assert.deepEqual(live["com.posthog"].scopes, ["query:read", "project:read"]);
    assert.ok(!live.client_name.match(/posthog|official|verified|trusted/i));
    assert.ok(JSON.stringify(live).length < 5 * 1024);

    const preview = ph.posthogClientMetadata("https://cobrai-abc.vercel.app");
    assert.equal(preview.client_id, "https://cobrai-abc.vercel.app/api/integrations/posthog/client-metadata");
    assert.ok(preview.redirect_uris.includes("http://localhost:3101/api/integrations/posthog/callback"));
});

test("config: live client_id by default, overridable for local testing", () => {
    assert.deepEqual(ph.posthogOauthConfig(), {
        clientId: "https://cobrai.uk/api/integrations/posthog/client-metadata",
        redirectUri: "https://cobrai.uk/api/integrations/posthog/callback",
    });
    process.env.POSTHOG_OAUTH_CLIENT_ID = "https://preview.vercel.app/api/integrations/posthog/client-metadata";
    assert.equal(ph.posthogOauthConfig().clientId, process.env.POSTHOG_OAUTH_CLIENT_ID);
    delete process.env.POSTHOG_OAUTH_CLIENT_ID;
});

test("region: only PostHog Cloud US and EU are trusted with the token", () => {
    assert.equal(ph.posthogRegion("https://us.posthog.com"), "us");
    assert.equal(ph.posthogRegion("https://eu.posthog.com/"), "eu");
    for (const bad of ["http://eu.posthog.com", "https://eu.posthog.com.evil.test", "https://evil.test", "https://us.posthog.com:444", "https://us.posthog.com/x", null]) {
        assert.equal(ph.posthogRegion(bad), null, String(bad));
    }
});

test("code exchange: PKCE, no secret, region and granted projects from the response", async () => {
    handler = () => json({ access_token: "pha_A", refresh_token: "phr_R", expires_in: 604800, scoped_teams: [123, "x y"], scoped_organizations: [], posthog_base_url: "https://eu.posthog.com" });
    const tokens = await ph.exchangePosthogCode("CODE", "VERIFIER");
    assert.equal(calls[0].url.href, "https://oauth.posthog.com/oauth/token/");
    const body = new URLSearchParams(calls[0].init.body);
    assert.equal(body.get("grant_type"), "authorization_code");
    assert.equal(body.get("code_verifier"), "VERIFIER");
    assert.equal(body.get("client_id"), "https://cobrai.uk/api/integrations/posthog/client-metadata");
    assert.equal(body.get("client_secret"), null);
    assert.equal(tokens.region, "eu");
    assert.deepEqual(tokens.projectIds, ["123"]);
    assert.equal(tokens.refreshToken, "phr_R");
    assert.ok(Math.abs(new Date(tokens.expiresAt).getTime() - (Date.now() + 604800_000)) < 5000);
});

test("code exchange: an unknown region or a rejected code fails clearly, without the token", async () => {
    handler = () => json({ access_token: "pha_SECRET", posthog_base_url: "https://evil.test" });
    await assert.rejects(ph.exchangePosthogCode("C", "V"), (e) => /region/.test(e.message) && !e.message.includes("SECRET"));
    handler = () => json({ error: "invalid_grant" }, 400);
    await assert.rejects(ph.exchangePosthogCode("C", "V"), /didn't complete/);
    await assert.rejects(ph.refreshPosthogToken("phr_X"), /Disconnect and connect it again/);
});

test("projects: named from the granted project ids, on the account's own region", async () => {
    handler = (url) => json({ id: Number(url.pathname.split("/")[3]), name: "Main app" });
    const projects = await ph.posthogProjects({ region: "eu", accessToken: "pha_A", projectIds: ["123"], organizationIds: [] });
    assert.deepEqual(projects, [{ id: "123", name: "Main app" }]);
    assert.equal(calls[0].url.href, "https://eu.posthog.com/api/projects/123/");
    assert.equal(calls[0].init.headers.Authorization, "Bearer pha_A");
});

test("projects: a whole organisation lists all its projects", async () => {
    handler = () => json({ results: [{ id: 1, name: "Web" }, { id: 2, name: "" }, { id: "bad", name: "x" }] });
    const projects = await ph.posthogProjects({ region: "us", accessToken: "pha_A", projectIds: [], organizationIds: ["0190-org"] });
    assert.deepEqual(projects, [{ id: "1", name: "Web" }, { id: "2", name: "Project 2" }]);
    assert.equal(calls[0].url.href, "https://us.posthog.com/api/organizations/0190-org/projects/");
});
