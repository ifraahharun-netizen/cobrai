// Slack and Zapier alerts: only the provider's own host is ever called, and
// each at-risk account is sent once. Run: npm run test:metrics
// Prisma and fetch are fakes; the URL checks, crypto and alert logic are real.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
    resolve(specifier, context, next) {
        if (specifier === "@/lib/prisma") {
            return { url: "data:text/javascript,export const prisma = globalThis.__alertPrisma;", shortCircuit: true };
        }
        if (specifier.startsWith("@/")) {
            return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
        }
        return next(specifier, context);
    },
});
process.env.TOKEN_ENC_KEY = "k".repeat(32);
process.env.NEXT_PUBLIC_APP_URL = "https://app.test";

const SLACK = "https://hooks.slack.com/services/T0/B0/abcd";
const ZAPIER = "https://hooks.zapier.com/hooks/catch/123/abc/";
let tool, risks, posts, reply, demoMode;

globalThis.__alertPrisma = {
    integration: {
        findMany: async () => (tool ? [{ ...tool }] : []),
        updateMany: async ({ where, data }) => {
            if (where.updatedAt && where.updatedAt !== tool.updatedAt) return { count: 0 };
            Object.assign(tool, data, { updatedAt: tool.updatedAt + 1 });
            return { count: 1 };
        },
    },
    workspace: { findUnique: async () => ({ currency: "GBP", demoMode }) },
    accountRisk: { findMany: async () => risks },
};

const { parseWebhookUrl, slackAlertMessage } = await import("../src/lib/integrations/alertTools.ts");
const { sendRiskAlerts } = await import("../src/lib/integrations/riskAlerts.ts");
const { encrypt } = await import("../src/lib/crypto.ts");

const realFetch = globalThis.fetch;
const risk = (id, over = {}) => ({
    id, customerId: `c_${id}`, companyName: `Co ${id}`, riskScore: 80, reasonLabel: "Failed payment",
    mrr: 120, customer: { currency: null }, ...over,
});
const connect = (provider, url, ids = []) => {
    tool = { id: "i1", provider, accessTokenEnc: encrypt(url), metadata: { alertedIds: ids }, updatedAt: 1 };
};

beforeEach(() => {
    posts = [];
    reply = () => new Response("ok");
    risks = [];
    demoMode = false;
    globalThis.fetch = async (url, init) => {
        posts.push({ url, body: JSON.parse(init.body), redirect: init.redirect });
        return reply();
    };
});
afterEach(() => { globalThis.fetch = realFetch; });

test("webhook URLs: only the provider's own host and path", () => {
    assert.equal(parseWebhookUrl("slack", ` ${SLACK} `), SLACK);
    assert.equal(parseWebhookUrl("zapier", ZAPIER), ZAPIER);
    for (const bad of [
        "http://hooks.slack.com/services/T0/B0/abcd",
        "https://hooks.slack.com.evil.test/services/T0/B0/abcd",
        "https://evil.test@hooks.slack.com/services/T0/B0/abcd",
        "https://hooks.slack.com@evil.test/services/T0/B0/abcd",
        "https://hooks.slack.com:8443/services/T0/B0/abcd",
        "https://hooks.slack.com/services/../x",
        "https://169.254.169.254/services/T0/B0/abcd",
        "http://localhost:3000", "", null, 5, ZAPIER,
    ]) assert.equal(parseWebhookUrl("slack", bad), null, String(bad));
    assert.equal(parseWebhookUrl("zapier", SLACK), null);
});

test("Slack: company names can't add links or mentions", () => {
    const { text } = slackAlertMessage([{ accountId: "a", customerId: null, company: "<!channel>\n<http://x|y>", riskScore: 80, reason: "r", mrr: 1, currency: "GBP", url: "https://app.test/a" }]);
    assert.ok(!text.includes("<!channel>") && !text.includes("<http://x"));
});

test("a new at-risk account is sent once, and again only after recovering", async () => {
    connect("slack", SLACK, ["old"]);
    risks = [risk("old"), risk("new")];
    await sendRiskAlerts("ws");
    assert.equal(posts.length, 1);
    assert.equal(posts[0].url, SLACK);
    assert.equal(posts[0].redirect, "error");
    assert.ok(posts[0].body.text.includes("Co new") && !posts[0].body.text.includes("Co old"));

    await sendRiskAlerts("ws");
    assert.equal(posts.length, 1);

    risks = [risk("old")];
    await sendRiskAlerts("ws");
    risks = [risk("old"), risk("new")];
    await sendRiskAlerts("ws");
    assert.equal(posts.length, 2);
});

test("two syncs finishing together send one alert", async () => {
    connect("slack", SLACK);
    risks = [risk("a")];
    await Promise.all([sendRiskAlerts("ws"), sendRiskAlerts("ws")]);
    assert.equal(posts.length, 1);
});

test("a failed alert is recorded and retried next time", async () => {
    connect("slack", SLACK);
    risks = [risk("a")];
    reply = () => new Response("no_service", { status: 404 });
    await sendRiskAlerts("ws");
    assert.deepEqual(tool.metadata.alertedIds, []);
    assert.match(tool.lastSyncError, /rejected/);
    assert.ok(!tool.lastSyncError.includes("hooks.slack.com"));

    reply = () => new Response("ok");
    await sendRiskAlerts("ws");
    assert.deepEqual(tool.metadata.alertedIds, ["a"]);
    assert.equal(tool.lastSyncError, null);
});

test("Zapier gets one request per account, the rest on the next run", async () => {
    connect("zapier", ZAPIER);
    risks = Array.from({ length: 30 }, (_, i) => risk(`r${i}`));
    await sendRiskAlerts("ws");
    assert.equal(posts.length, 25);
    assert.equal(posts[0].body.event, "account.at_risk");
    assert.equal(posts[0].body.url, "https://app.test/dashboard/accounts-at-risk/r0");
    await sendRiskAlerts("ws");
    assert.equal(posts.length, 30);
});

test("a stored URL for another host is never called, and demo workspaces send nothing", async () => {
    connect("slack", "https://evil.test/services/T0/B0/abcd");
    risks = [risk("a")];
    await sendRiskAlerts("ws");
    assert.equal(posts.length, 0);

    connect("slack", SLACK);
    demoMode = true;
    await sendRiskAlerts("ws");
    assert.equal(posts.length, 0);
});
