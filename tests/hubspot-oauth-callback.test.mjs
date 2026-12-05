// The HubSpot connect and callback must only act for the signed-in user who
// started the connect. Run: npm run test:metrics
// Runs the real routes and crypto. Prisma, Firebase, the sync and HubSpot's
// token endpoint are fakes, so nothing reaches a database or HubSpot.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const FAKES = {
    "@/lib/prisma": `export const prisma = globalThis.__hsPrisma;`,
    "@/lib/firebaseAdmin": `export const getAdminDb = () => globalThis.__hsDb;`,
    "@/lib/serverAuth": `export const requireUserFromAuthHeader = async () => {
        if (!globalThis.__hsUid) throw new Error("no token");
        return { uid: globalThis.__hsUid };
    };`,
    "@/lib/hubspot/afterConnect": `export const syncHubSpotAfterConnect = (id) => globalThis.__hsSynced.push(id);`,
    "@/lib/hubspot/tokens": `export const hubSpotExpiresAt = () => null;`,
};

registerHooks({
    resolve(specifier, context, next) {
        if (specifier in FAKES) {
            return { url: `data:text/javascript,${encodeURIComponent(FAKES[specifier])}`, shortCircuit: true };
        }
        if (specifier === "next/server") return next("next/server.js", context);
        if (specifier.startsWith("@/")) {
            return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
        }
        return next(specifier, context);
    },
});

let users;
let writes;
let docs;
let exchanges;
globalThis.__hsPrisma = {
    user: {
        findUnique: async ({ where }) =>
            users[where.firebaseUid] ? { workspaceId: users[where.firebaseUid] } : null,
    },
    integration: {
        upsert: async (args) => void writes.push(args),
        update: async () => {},
    },
};
const ref = { collection: () => ref, doc: (id) => (docs.push(id), ref), set: async () => {} };
globalThis.__hsDb = ref;

const { GET: connectRoute } = await import("../src/app/api/integrations/hubspot/connect/route.ts");
const { GET: callbackRoute } = await import("../src/app/api/integrations/hubspot/callback/route.ts");
const { sealHubSpotConnect, openHubSpotConnect } = await import("../src/lib/hubspot/oauthState.ts");
const { encrypt } = await import("../src/lib/crypto.ts");
const { NextRequest } = await import("next/server.js");

const realFetch = globalThis.fetch;
const realError = console.error;

beforeEach(() => {
    users = { uid_1: "ws_1", uid_victim: "ws_victim" };
    writes = [];
    globalThis.__hsSynced = [];
    docs = [];
    exchanges = [];
    globalThis.__hsUid = "uid_1";
    process.env.TOKEN_ENC_KEY = "k".repeat(32);
    process.env.HUBSPOT_CLIENT_ID = "hs_client";
    process.env.HUBSPOT_CLIENT_SECRET = "hs_fake_secret";
    process.env.NEXT_PUBLIC_APP_URL = "https://app.test";
    delete process.env.HUBSPOT_REDIRECT_URI;
    console.error = () => {};
    globalThis.fetch = async (url, init) => {
        assert.equal(new URL(url).host, "api.hubapi.com");
        exchanges.push(new URLSearchParams(init.body));
        return Response.json({ access_token: "a", refresh_token: "r", hub_id: 7, expires_in: 1800 });
    };
});
afterEach(() => {
    globalThis.fetch = realFetch;
    console.error = realError;
});

async function start() {
    const res = await connectRoute(new NextRequest("https://app.test/api/integrations/hubspot/connect"));
    const url = new URL((await res.json()).url);
    return { state: url.searchParams.get("state"), challenge: url.searchParams.get("code_challenge"), cookie: res.cookies.get("hubspot_oauth") };
}

async function finish({ state, cookies }) {
    const res = await callbackRoute(
        new NextRequest(`https://app.test/api/integrations/hubspot/callback?code=c&state=${state}`, {
            headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") },
        })
    );
    return { params: new URL(res.headers.get("location")).searchParams, res };
}

async function assertRefused(args, error = "invalid_oauth_state") {
    const { params } = await finish(args);
    assert.equal(params.get("error"), error);
    assert.deepEqual(exchanges, [], "the code must not be sent to HubSpot");
    assert.deepEqual(writes, []);
    assert.deepEqual(docs, []);
}

test("HubSpot: the user who started the connect gets it, with PKCE", async () => {
    const { state, challenge, cookie } = await start();
    assert.ok(cookie.httpOnly);
    assert.ok(!cookie.value.includes("uid_1") && !cookie.value.includes(state));

    const { params, res } = await finish({ state, cookies: { hubspot_oauth: cookie.value, hubspot_uid: "uid_victim" } });
    assert.equal(params.get("hubspot"), "connected");
    assert.equal(writes[0].where.workspaceId_provider.workspaceId, "ws_1");
    assert.equal(writes[0].create.workspaceId, "ws_1");
    assert.deepEqual(globalThis.__hsSynced, ["ws_1"]);
    assert.equal(docs[0], "uid_1");
    assert.equal(res.cookies.get("hubspot_oauth").value, "", "cookie is cleared");

    const { createHash } = await import("node:crypto");
    assert.equal(createHash("sha256").update(exchanges[0].get("code_verifier")).digest("base64url"), challenge);
});

test("HubSpot: the old cookies can't name a user", async () => {
    await assertRefused({
        state: "s",
        cookies: { hubspot_uid: "uid_victim", hubspot_oauth_state: "s", hubspot_code_verifier: "v" },
    });
});

test("HubSpot: forged, edited or borrowed cookies are refused", async () => {
    const { state, cookie } = await start();
    const plain = JSON.stringify({ purpose: "hubspot-oauth", uid: "uid_victim", workspaceId: "ws_victim", state, codeVerifier: "v", expiresAt: Date.now() + 60_000 });

    await assertRefused({ state, cookies: { hubspot_oauth: encodeURIComponent(plain) } });
    await assertRefused({ state, cookies: { hubspot_oauth: "v1:" + Buffer.from(plain).toString("base64") } });

    const raw = Buffer.from(cookie.value.slice(3), "base64");
    raw[raw.length - 1] ^= 1;
    await assertRefused({ state, cookies: { hubspot_oauth: "v1:" + raw.toString("base64") } });

    // Something else encrypted with the same key.
    await assertRefused({ state, cookies: { hubspot_oauth: encrypt(plain.replace("hubspot-oauth", "other")) } });
    await assertRefused({ state, cookies: { hubspot_oauth: encrypt("token") } });
});

test("HubSpot: another browser, or another connect's state, is refused", async () => {
    const mine = await start();
    const other = await start();
    await assertRefused({ state: mine.state, cookies: {} });
    await assertRefused({ state: other.state, cookies: { hubspot_oauth: mine.cookie.value } });
    await assertRefused({ state: "", cookies: { hubspot_oauth: mine.cookie.value } });
});

test("HubSpot: the cookie expires after ten minutes", () => {
    const now = Date.now();
    const sealed = sealHubSpotConnect({ uid: "u", workspaceId: "w", state: "s", codeVerifier: "v" }, now);
    assert.equal(openHubSpotConnect(sealed, "s", now + 10 * 60_000 - 1)?.uid, "u");
    assert.equal(openHubSpotConnect(sealed, "s", now + 10 * 60_000), null);
});

test("HubSpot: a user who has changed workspace is refused", async () => {
    const { state, cookie } = await start();
    users.uid_1 = "ws_other";
    await assertRefused({ state, cookies: { hubspot_oauth: cookie.value } }, "no_workspace");
});

test("HubSpot: connect needs a sign-in, a workspace and the encryption key", async () => {
    const status = async () => (await connectRoute(new NextRequest("https://app.test/api/integrations/hubspot/connect"))).status;
    globalThis.__hsUid = null;
    assert.equal(await status(), 401);
    globalThis.__hsUid = "uid_none";
    assert.equal(await status(), 404);
    globalThis.__hsUid = "uid_1";
    delete process.env.TOKEN_ENC_KEY;
    assert.equal(await status(), 500);
});

test("HubSpot: connect asks for company read access only", async () => {
    const res = await connectRoute(new NextRequest("https://app.test/api/integrations/hubspot/connect"));
    assert.equal(new URL((await res.json()).url).searchParams.get("scope"), "oauth crm.objects.companies.read");
});
