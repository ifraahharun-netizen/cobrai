// Mixpanel: which hosts are called, how usage is counted, and that
// partial data is refused. Run: npm run test:metrics. fetch is a fake.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({
    resolve(specifier, context, next) {
        if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
        return next(specifier, context);
    },
});
const tools = await import("../src/lib/usage/tools.ts");
const { summariseUsage } = await import("../src/lib/usage/summary.ts");
const { billingRiskInputs, usageDropPct } = await import("../src/lib/risk/billingRisk.ts");
const { buildAccountRisk } = await import("../src/lib/risk/buildAccountRisk.ts");

let calls, handler;
const realFetch = globalThis.fetch;
beforeEach(() => {
    calls = [];
    globalThis.fetch = async (u, init) => { const url = new URL(u); calls.push({ url, init }); return handler(url, init); };
});
afterEach(() => { globalThis.fetch = realFetch; });

const MP = { region: "in", projectId: "34", username: "u", secret: "SECRET" };

test("regions are a fixed list", () => {
    for (const bad of ["evil.test", "__proto__", "toString", "", null]) assert.equal(tools.isUsageRegion("mixpanel", bad), false, String(bad));
    assert.ok(tools.isUsageRegion("mixpanel", "in"));
});

const NOW = Date.UTC(2026, 10, 30, 12);
const ev = (id, daysAgo, event = "Open") => JSON.stringify({ event, properties: { time: Math.floor(NOW / 1000) - daysAgo * 86400, distinct_id: id } });
const stream = (text, size = 37) => new Response(new ReadableStream({ start(c) { const b = new TextEncoder().encode(text); for (let i = 0; i < b.length; i += size) c.enqueue(b.slice(i, i + size)); c.close(); } }));

test("Mixpanel: streams events, counts both windows, and looks up emails", async () => {
    const lines = [ev("u1", 0), ev("u1", 1), ev("u1", 14), ev("u1", 15), ev("u1", 28), ev("u1", 29), ev("u1", 2, "$identify"), ev("é@x.com", 1), ev("$device:z", 1), ev("", 1)];
    handler = (url, init) => {
        if (url.host === "data-in.mixpanel.com") return stream(lines.join("\n") + "\n");
        assert.equal(url.host, "in.mixpanel.com");
        assert.deepEqual(JSON.parse(new URLSearchParams(init.body).get("distinct_ids")), ["u1"]);
        return Response.json({ results: [{ $distinct_id: "u1", $properties: { $email: "U1@x.com" } }] });
    };
    const usage = await tools.fetchMixpanelUsage(MP, NOW);
    const u = usage.get("u1@x.com");
    assert.deepEqual([u.current, u.previous, u.days.size, u.days.has(2)], [2, 2, 6, false]);
    assert.equal(usage.get("é@x.com").current, 1);
    assert.equal(usage.size, 2);
    assert.equal(calls[0].url.searchParams.get("from_date"), "2026-11-01");
    assert.equal(calls[0].url.searchParams.get("to_date"), "2026-11-30");
    assert.equal(calls[0].init.redirect, "error");
});

test("Mixpanel: an export cut off part way is refused, not counted", async () => {
    handler = () => stream(ev("a@x.com", 1) + "\n" + ev("a@x.com", 2).slice(0, 30));
    await assert.rejects(tools.fetchMixpanelUsage(MP, NOW), /stopped early/);
    handler = () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(ev("a@x.com", 1) + "\n")); }, pull(c) { c.error(new Error("SECRET")); } }));
    await assert.rejects(tools.fetchMixpanelUsage(MP, NOW), (e) => !e.message.includes("SECRET"));
});

const user = (days, current, previous) => ({ days: new Set(days), current, previous });
const customers = [{ id: "a", email: "x@acme.com", website: null }, { id: "b", email: "y@beta.io", website: null }, { id: "c", email: "z@quiet.io", website: null }];
test("customers: users add up, quiet ones are kept, unseen ones stay unknown", () => {
    const last = { activeDays7d: 2, activeDays30d: 9, changePct: 0, lastActiveAt: "2026-10-01T00:00:00.000Z" };
    const out = summariseUsage(new Map([["p@acme.com", user([1, 9], 5, 30)], ["q@acme.com", user([1, 2], 5, 10)], ["y@beta.io", user([0], 1, 2)]]), customers, { c: last, gone: last }, NOW);
    assert.deepEqual(out.a, { activeDays7d: 2, activeDays30d: 3, changePct: -75, lastActiveAt: "2026-11-29T00:00:00.000Z" });
    assert.equal(out.b.changePct, null, "too few events to call a change");
    assert.deepEqual(out.c, { activeDays7d: 0, activeDays30d: 0, changePct: null, lastActiveAt: last.lastActiveAt });
    assert.ok(!("gone" in out));
    assert.deepEqual(summariseUsage(new Map(), customers, {}, NOW), {});
    assert.deepEqual([out.a, out.b, undefined].map(usageDropPct), [75, null, null]);
});

test("scoring: unknown usage never counts against a customer, a drop does", () => {
    const base = { mrrMinor: 1000, previousMonthMrrMinor: 1000, subscriptionStatus: "active", cancelAtPeriodEnd: false, invoices: [] };
    const none = billingRiskInputs(base);
    assert.deepEqual([none.lastActiveAt, none.usageDropPct], [null, null]);
    const score = (usage) => buildAccountRisk({ id: "a", name: "A", ...billingRiskInputs({ ...base, usage }) }).riskScore;
    assert.equal(score(undefined), 0);
    assert.equal(score({ activeDays7d: 5, activeDays30d: 20, changePct: 10, lastActiveAt: new Date().toISOString() }), 0);
    assert.ok(score({ activeDays7d: 0, activeDays30d: 2, changePct: -75, lastActiveAt: new Date(Date.now() - 12 * 864e5).toISOString() }) > 25);
});

test("scoring: the high-value bonus starts at 10,000 a month, not 100", () => {
    const score = (mrrMinor) => buildAccountRisk({ id: "a", name: "A", ...billingRiskInputs({ mrrMinor, previousMonthMrrMinor: null, subscriptionStatus: "active", cancelAtPeriodEnd: true, invoices: [] }) }).riskScore;
    assert.deepEqual([4_900, 12_000, 999_999, 1_000_000].map(score), [60, 60, 60, 65]);
});
