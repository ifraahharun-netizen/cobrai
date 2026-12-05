// Zendesk and Intercom: which hosts are called, how tickets are counted and
// matched, and who may finish an Intercom connect. Run: npm run test:metrics
// Prisma and fetch are fakes; nothing reaches a database or either service.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const FAKES = {
    "@/lib/prisma": `export const prisma = globalThis.__supPrisma;`,
    "@/lib/apiAuth": `export const requireOwnedWorkspace = async () => globalThis.__supUid
        ? { ok: true, workspaceId: "ws_1", user: { firebaseUid: globalThis.__supUid } }
        : { ok: false, response: new Response(null, { status: 401 }) };`,
    "@/lib/rateLimit": `export const ratelimit = { limit: async () => ({ success: true }) };`,
    "@/lib/integrations/riskAlerts": `export const appBaseUrl = () => "https://app.test";`,
    "@/lib/support/sync": `export const rescoreAfter = (...a) => globalThis.__supRescored.push(a);`,
};
registerHooks({
    resolve(specifier, context, next) {
        if (specifier in FAKES) return { url: `data:text/javascript,${encodeURIComponent(FAKES[specifier])}`, shortCircuit: true };
        if (specifier === "next/server") return next("next/server.js", context);
        if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
        return next(specifier, context);
    },
});

let calls, handler, writes, users, rows;
globalThis.__supPrisma = {
    user: { findUnique: async ({ where }) => users[where.firebaseUid] ?? null },
    integration: { upsert: async (a) => void writes.push(a), findMany: async () => rows },
};
const tools = await import("../src/lib/support/tools.ts");
const { ToolError } = await import("../src/lib/integrations/toolRequest.ts");
const { matchTickets } = await import("../src/lib/support/match.ts");
const { getOpenTickets } = await import("../src/lib/support/openTickets.ts");
const { supportTicketImpact } = await import("../src/lib/risk/computeRiskScore.ts");
const { decrypt } = await import("../src/lib/crypto.ts");
const zendesk = await import("../src/app/api/integrations/zendesk/connect/route.ts");
const start = await import("../src/app/api/integrations/intercom/connect/route.ts");
const finish = await import("../src/app/api/integrations/intercom/callback/route.ts");
const { NextRequest } = await import("next/server.js");

const realFetch = globalThis.fetch;
const realError = console.error;
beforeEach(() => {
    calls = []; writes = []; rows = []; users = { uid_1: { workspaceId: "ws_1" } };
    globalThis.__supRescored = [];
    globalThis.__supUid = "uid_1";
    process.env.TOKEN_ENC_KEY = "k".repeat(32);
    process.env.INTERCOM_CLIENT_ID = "ic"; process.env.INTERCOM_CLIENT_SECRET = "is";
    console.error = () => {};
    globalThis.fetch = async (u, init) => {
        const url = new URL(u);
        const body = init.body ? JSON.parse(init.body) : null;
        calls.push({ url, body, init });
        return handler(url, body);
    };
});
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; });

const CRED = { subdomain: "acme", clientId: "c", clientSecret: "s" };

test("Zendesk address: only ever a zendesk.com subdomain", () => {
    for (const ok of ["acme", " Acme ", "acme.zendesk.com", "https://acme.zendesk.com/agent"]) assert.equal(tools.parseZendeskSubdomain(ok), "acme", ok);
    for (const bad of ["", "evil.com", "acme.zendesk.com.evil.test", "a/b", "a@b", "evil.test#", "http://acme.zendesk.com", "acme.evil.zendesk.com", "-a", "169.254.169.254", "a:80", null, {}])
        assert.equal(tools.parseZendeskSubdomain(bad), null, String(bad));
});

test("Zendesk: pages through tickets on its own host and counts by email", async () => {
    handler = (url) => {
        if (url.pathname === "/oauth/tokens") return Response.json({ access_token: "t" }, { status: 201 });
        if (url.pathname.includes("show_many")) {
            assert.equal(url.searchParams.get("ids"), "1,2");
            return Response.json({ users: [{ id: 1, email: "A@x.com" }, { id: 2, email: null }] });
        }
        assert.equal(url.searchParams.get("query"), "status<solved");
        assert.equal(url.searchParams.get("filter[type]"), "ticket");
        return url.searchParams.get("page[after]")
            ? Response.json({ results: [{ requester_id: 1 }], meta: { has_more: false } })
            : Response.json({ results: [{ requester_id: 1 }, { requester_id: 2 }], meta: { has_more: true, after_cursor: "n" }, links: { next: "https://evil.test/" } });
    };
    const { counts, truncated } = await tools.fetchZendeskTickets(CRED);
    assert.deepEqual([...counts], [["a@x.com", 2]]);
    assert.equal(truncated, false);
    for (const c of calls) { assert.equal(c.url.host, "acme.zendesk.com"); assert.equal(c.init.redirect, "error"); }
    assert.equal(calls[0].body.scope, "read");
});

test("Intercom: counts each open conversation once and looks emails up 15 at a time", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `c${i}`);
    handler = (url, body) => {
        if (url.pathname === "/conversations/search") {
            assert.deepEqual(body.query.value[0], { field: "open", operator: "=", value: true });
            return body.pagination.starting_after
                ? Response.json({ conversations: [{ contacts: { contacts: [{ id: "c0" }, { id: "c1" }] } }], pages: {} })
                : Response.json({ conversations: ids.map((id) => ({ contacts: { contacts: [{ id }] } })), pages: { next: { starting_after: "n" } } });
        }
        assert.ok(body.query.value.length <= 15);
        return Response.json({ data: body.query.value.map((id) => ({ id, email: `${id}@x.com` })) });
    };
    const { counts } = await tools.fetchIntercomTickets({ accessToken: "t", host: "api.eu.intercom.io" });
    assert.equal(counts.size, 20);
    assert.equal(counts.get("c0@x.com"), 2);
    assert.equal(counts.get("c1@x.com"), 1);
    await assert.rejects(tools.fetchIntercomTickets({ accessToken: "t", host: "evil.test" }), ToolError);
});

test("a refused connection says what to do, without leaking details", async () => {
    handler = () => Response.json({}, { status: 401 });
    await assert.rejects(tools.fetchIntercomTickets({ accessToken: "SECRET", host: "api.intercom.io" }), (e) => /connect it again/.test(e.message) && !e.message.includes("SECRET"));
    await assert.rejects(tools.checkZendesk(CRED), /rejected these details/);
});

test("matching: exact email, then a company domain that fits one customer", () => {
    const customers = [
        { id: "a", email: "billing@acme.com", website: null },
        { id: "b", email: "me@gmail.com", website: "https://www.beta.io/x" },
        { id: "c", email: "x@shared.com", website: null },
        { id: "d", email: "y@shared.com", website: null },
    ];
    const counts = new Map([["billing@acme.com", 1], ["dev@acme.com", 2], ["you@gmail.com", 9], ["ops@beta.io", 3], ["x@shared.com", 4], ["z@shared.com", 8], ["n@nowhere.com", 1]]);
    assert.deepEqual(matchTickets(counts, customers), { a: 3, b: 3, c: 4 });
});

test("tickets add up across tools; scoring starts at three and stops at ten points", async () => {
    rows = [{ metadata: { openTickets: { a: 2, b: 1 } } }, { metadata: { openTickets: { a: 1, x: "bad" } } }, { metadata: null }];
    assert.deepEqual([...(await getOpenTickets("ws_1"))], [["a", 3], ["b", 1]]);
    assert.deepEqual([2, 3, 4, 50].map(supportTicketImpact), [0, 6, 8, 10]);
});

const zReq = (body) => new Request("https://app.test", { method: "POST", body: JSON.stringify(body) });
test("Zendesk connect: checks first, saves encrypted, and refuses bad details", async () => {
    assert.equal((await zendesk.POST(zReq({ ...CRED, subdomain: "evil.com" }))).status, 400);
    assert.equal(calls.length, 0);
    handler = () => Response.json({ error: "invalid_client" }, { status: 401 });
    assert.equal((await zendesk.POST(zReq(CRED))).status, 422);
    assert.equal(writes.length, 0);

    handler = (url) => url.pathname === "/oauth/tokens" ? Response.json({ access_token: "t" }) : Response.json({ results: [] });
    assert.equal((await zendesk.POST(zReq(CRED))).status, 200);
    const saved = writes[0].create.accessTokenEnc;
    assert.ok(!JSON.stringify(writes).includes('"clientSecret"'));
    assert.deepEqual(JSON.parse(decrypt(saved)), CRED);
    assert.deepEqual(globalThis.__supRescored, [["ws_1", "zendesk"]]);
    globalThis.__supUid = null;
    assert.equal((await zendesk.POST(zReq(CRED))).status, 401);
});

async function begin() {
    const res = await start.GET(new Request("https://app.test"));
    return { state: new URL((await res.json()).url).searchParams.get("state"), cookie: res.cookies.get("intercom_oauth").value };
}
async function end(state, cookie) {
    const res = await finish.GET(new NextRequest(`https://app.test/cb?code=c&state=${state}`, { headers: cookie ? { cookie: `intercom_oauth=${cookie}` } : {} }));
    assert.equal(res.cookies.get("intercom_oauth").value, "");
    return new URL(res.headers.get("location")).searchParams;
}
test("Intercom connect: finds the region and belongs to whoever started it", async () => {
    handler = (url) => {
        if (url.pathname === "/auth/eagle/token") return Response.json({ access_token: "tok" });
        return url.host === "api.eu.intercom.io" ? Response.json({ app: { id_code: "ab", name: "Acme" } }) : Response.json({}, { status: 401 });
    };
    const { state, cookie } = await begin();
    assert.equal((await end(state, cookie)).get("intercom"), "connected");
    assert.deepEqual(JSON.parse(decrypt(writes[0].create.accessTokenEnc)), { accessToken: "tok", host: "api.eu.intercom.io" });

    writes = []; calls = [];
    const other = await begin();
    assert.equal((await end(state, null)).get("error"), "invalid_oauth_state");
    assert.equal((await end(other.state, cookie)).get("error"), "invalid_oauth_state");
    users.uid_1 = { workspaceId: "ws_other" };
    assert.equal((await end(other.state, other.cookie)).get("error"), "no_workspace");
    assert.equal(writes.length + calls.length, 0);
});
