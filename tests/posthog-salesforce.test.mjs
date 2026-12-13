// PostHog usage and Salesforce accounts: which hosts are called, what is
// read, and that partial or unsafe data is refused. Run: npm run test:metrics.
// fetch is a fake.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
registerHooks({
    resolve(specifier, context, next) {
        if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
        return next(specifier, context);
    },
});
const usage = await import("../src/lib/usage/tools.ts");
const sf = await import("../src/lib/salesforce/api.ts");

let calls, handler;
const realFetch = globalThis.fetch;
beforeEach(() => {
    calls = [];
    globalThis.fetch = async (u, init) => { const url = new URL(u); calls.push({ url, init }); return handler(url, init); };
});
afterEach(() => { globalThis.fetch = realFetch; });

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const PH = { region: "eu", projectId: "123", apiKey: "phx_SECRETSECRET" };

test("PostHog: regions are a fixed list", () => {
    for (const bad of ["in", "evil.test", "__proto__", "", null]) assert.equal(usage.isUsageRegion("posthog", bad), false, String(bad));
    assert.ok(usage.isUsageRegion("posthog", "us"));
    assert.ok(usage.isUsageRegion("posthog", "eu"));
});

test("PostHog: one HogQL query to the region's host, rows become usage by email", async () => {
    handler = () => json({ results: [
        ["Ana@Acme.com", [0, 1, 1, 15, 40, "x"], 12, 30],
        ["ana@acme.com", [3], 2, 0],
        ["not-an-email", [1], 1, 0],
    ] });
    const byEmail = await usage.fetchPosthogUsage(PH);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url.href, "https://eu.posthog.com/api/projects/123/query/");
    assert.equal(calls[0].init.headers.Authorization, "Bearer phx_SECRETSECRET");
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.query.kind, "HogQLQuery");
    assert.match(body.query.query, /FROM events/);
    assert.match(body.query.query, /'\$feature_flag_called'/);

    assert.deepEqual([...byEmail.keys()], ["ana@acme.com"]);
    const ana = byEmail.get("ana@acme.com");
    assert.deepEqual([...ana.days].sort((a, b) => a - b), [0, 1, 3, 15]);
    assert.equal(ana.current, 14);
    assert.equal(ana.previous, 30);
});

test("PostHog: a full page of rows is refused, not counted", async () => {
    handler = () => json({ results: Array.from({ length: 50_000 }, (_, i) => [`u${i}@x.com`, [1], 1, 0]) });
    await assert.rejects(usage.fetchPosthogUsage(PH), /up to 49,999 active users/);
});

test("PostHog: errors read clearly and never echo the key", async () => {
    handler = () => json({ detail: "nope" }, 404);
    await assert.rejects(usage.checkPosthog(PH), /couldn't find that project/);
    handler = () => json({ detail: "nope" }, 403);
    await assert.rejects(usage.checkPosthog(PH), (e) => /permission/.test(e.message) && !e.message.includes("SECRET"));
    calls = [];
    await assert.rejects(usage.checkPosthog({ ...PH, projectId: "../1" }));
    await assert.rejects(usage.checkPosthog({ ...PH, region: "evil.test" }));
    assert.equal(calls.length, 0);
});

test("Salesforce: only https Salesforce hosts are trusted as the instance", () => {
    assert.equal(sf.parseInstanceUrl("https://acme.my.salesforce.com"), "https://acme.my.salesforce.com");
    assert.equal(sf.parseInstanceUrl("https://ACME.my.salesforce.com/path"), "https://acme.my.salesforce.com");
    assert.equal(sf.parseInstanceUrl("https://na1.force.com"), "https://na1.force.com");
    for (const bad of [
        "http://acme.my.salesforce.com",
        "https://salesforce.com.evil.test",
        "https://evilsalesforce.com",
        "https://acme.my.salesforce.com:8443",
        "https://user:pw@acme.my.salesforce.com",
        "javascript:alert(1)",
        null,
    ]) assert.equal(sf.parseInstanceUrl(bad), null, String(bad));
});

test("Salesforce: websites become bare domains", () => {
    assert.equal(sf.websiteDomain("https://www.Acme.com/about"), "acme.com");
    assert.equal(sf.websiteDomain("acme.co.uk"), "acme.co.uk");
    assert.equal(sf.websiteDomain("not a site"), null);
    assert.equal(sf.websiteDomain(null), null);
});

test("Salesforce: accounts are read page by page; no MRR is invented", async () => {
    const CREDS = { accessToken: "TOKEN", instanceUrl: "https://acme.my.salesforce.com" };
    handler = (url) => {
        if (url.pathname.endsWith("/query")) {
            return json({ done: false, nextRecordsUrl: "/services/data/v62.0/query/01g-2000", records: [
                { Id: "001A", Name: "Acme", Website: "www.acme.com", Type: "Customer - Direct", CreatedDate: "2025-01-02T00:00:00.000+0000", LastModifiedDate: "2026-11-01T00:00:00.000+0000", LastActivityDate: "2026-12-01", AnnualRevenue: 5_000_000 },
            ] });
        }
        assert.equal(url.pathname, "/services/data/v62.0/query/01g-2000");
        return json({ done: true, records: [{ Id: "001B", Name: "Beta", Website: null, Type: null, CreatedDate: "bad", LastModifiedDate: "2026-10-01T00:00:00.000+0000", LastActivityDate: null }, { Name: "no id" }] });
    };
    const { accounts, truncated } = await sf.fetchSalesforceAccounts(CREDS);
    assert.equal(truncated, false);
    assert.ok(calls.every((c) => c.url.host === "acme.my.salesforce.com" && c.init.headers.Authorization === "Bearer TOKEN"));
    assert.match(decodeURIComponent(calls[0].url.search), /FROM Account ORDER BY LastModifiedDate DESC LIMIT 2001/);
    assert.equal(accounts.length, 2);
    assert.deepEqual(accounts[0], {
        externalId: "001A", name: "Acme", domain: "acme.com", stage: "Customer - Direct",
        createdAt: new Date("2025-01-02T00:00:00.000Z"),
        activityAt: new Date("2026-12-01"),
        estimatedMrrMajor: null,
    });
    assert.equal(accounts[1].createdAt, null);
    assert.deepEqual(accounts[1].activityAt, new Date("2026-10-01T00:00:00.000Z"));
});

test("Salesforce: a next page outside the API, or an expired token, is refused", async () => {
    const CREDS = { accessToken: "TOKEN", instanceUrl: "https://acme.my.salesforce.com" };
    handler = () => json({ done: false, nextRecordsUrl: "https://evil.test/steal", records: [] });
    await assert.rejects(sf.fetchSalesforceAccounts(CREDS), sf.SalesforceReconnectError);
    assert.equal(calls.length, 1);

    handler = () => json([{ errorCode: "INVALID_SESSION_ID", message: "Session expired" }], 401);
    await assert.rejects(sf.fetchSalesforceAccounts(CREDS), sf.SalesforceReconnectError);
    handler = () => json([{ errorCode: "API_DISABLED_FOR_ORG", message: "no" }], 403);
    await assert.rejects(sf.salesforceOrg(CREDS), /API access/);
    await assert.rejects(sf.fetchSalesforceAccounts({ ...CREDS, instanceUrl: "https://evil.test" }), sf.SalesforceReconnectError);
});
