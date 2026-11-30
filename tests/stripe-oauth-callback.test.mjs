// The Stripe Connect OAuth callback must never store or log tokens in plain
// text. Run: npm run test:metrics
// Runs the real route and the real crypto module. Prisma, the first sync and
// Stripe's token endpoint are fakes, so nothing reaches a database or Stripe.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const FAKES = {
    "@/lib/prisma": `export const prisma = globalThis.__fakePrisma;`,
    "@/lib/stripe-connect/afterConnect": `export const syncStripeAfterConnect = (id) => globalThis.__synced.push(id);`,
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

const ACCESS = "fake_access_token_value";
const REFRESH = "fake_refresh_token_value";
const CODE = "fake_auth_code";
const TOKENS = { stripe_user_id: "acct_1", access_token: ACCESS, refresh_token: REFRESH, scope: "read_write" };

let writes;
globalThis.__fakePrisma = {
    user: { findUnique: async () => ({ workspaceId: "ws_1" }) },
    workspace: { update: async (args) => void writes.push({ table: "workspace", ...args }) },
    integration: { upsert: async (args) => void writes.push({ table: "integration", ...args }) },
};

const { GET } = await import("../src/app/api/integrations/stripe/oauth/callback/route.ts");
const { decrypt } = await import("../src/lib/crypto.ts");
const { NextRequest } = await import("next/server.js");

const realFetch = globalThis.fetch;
const realLog = { error: console.error, log: console.log, warn: console.warn };
let logged;

beforeEach(() => {
    writes = [];
    logged = [];
    globalThis.__synced = [];
    process.env.TOKEN_ENC_KEY = "k".repeat(32);
    process.env.STRIPE_SECRET_KEY = "fake_secret";
    process.env.STRIPE_CONNECT_CLIENT_ID = "ca_fake";
    process.env.NEXT_PUBLIC_APP_URL = "https://app.test";
    for (const k of Object.keys(realLog)) {
        console[k] = (...args) => logged.push(args.map((a) => (a instanceof Error ? a.stack : JSON.stringify(a))).join(" "));
    }
});
afterEach(() => {
    globalThis.fetch = realFetch;
    Object.assign(console, realLog);
});

async function connect(body, status = 200) {
    globalThis.fetch = async (url) => {
        assert.equal(String(url), "https://connect.stripe.com/oauth/token");
        return Response.json(body, { status });
    };
    const res = await GET(
        new NextRequest(`https://app.test/api/integrations/stripe/oauth/callback?code=${CODE}&state=s`, {
            headers: { cookie: "stripe_uid=uid_1" },
        })
    );
    return new URL(res.headers.get("location")).searchParams;
}

function assertNothingSecretLogged() {
    const all = logged.join("\n");
    for (const secret of [ACCESS, REFRESH, CODE]) assert.ok(!all.includes(secret), `logged ${secret}`);
}

test("tokens are encrypted in every column, on first connect and on reconnect", async () => {
    assert.equal((await connect(TOKENS)).get("stripe"), "connected");

    const ws = writes.find((w) => w.table === "workspace").data;
    const integ = writes.find((w) => w.table === "integration");
    const pairs = [
        [ws.stripeAccessTokenEnc, ws.stripeRefreshTokenEnc],
        [integ.create.accessTokenEnc, integ.create.refreshTokenEnc],
        [integ.update.accessTokenEnc, integ.update.refreshTokenEnc],
    ];
    for (const [access, refresh] of pairs) {
        assert.match(access, /^v1:/);
        assert.match(refresh, /^v1:/);
        assert.equal(decrypt(access), ACCESS);
        assert.equal(decrypt(refresh), REFRESH);
    }

    const stored = JSON.stringify(writes);
    assert.ok(!stored.includes(ACCESS) && !stored.includes(REFRESH));
    assert.deepEqual(globalThis.__synced, ["ws_1"]);
    assertNothingSecretLogged();
});

test("missing tokens are stored as null, not as an encrypted empty string", async () => {
    await connect({ ...TOKENS, access_token: "", refresh_token: undefined });
    const ws = writes.find((w) => w.table === "workspace").data;
    assert.equal(ws.stripeAccessTokenEnc, null);
    assert.equal(ws.stripeRefreshTokenEnc, null);
});

test("without an encryption key nothing is saved, rather than plain text", async () => {
    delete process.env.TOKEN_ENC_KEY;
    assert.equal((await connect(TOKENS)).get("error"), "server_error");
    assert.deepEqual(writes, []);
    assert.deepEqual(globalThis.__synced, []);
    assertNothingSecretLogged();
});

test("a rejected token exchange logs the error code only", async () => {
    const params = await connect({ error: "invalid_grant", error_description: `Authorization code does not exist: ${CODE}` }, 400);
    assert.equal(params.get("error"), "stripe_oauth_failed");
    assert.deepEqual(writes, []);
    assert.match(logged.join("\n"), /invalid_grant/);
    assertNothingSecretLogged();
});

test("a token response with no account id does not log its tokens", async () => {
    const params = await connect({ ...TOKENS, stripe_user_id: undefined });
    assert.equal(params.get("error"), "missing_stripe_account");
    assert.deepEqual(writes, []);
    assert.ok(logged.length > 0);
    assertNothingSecretLogged();
});
