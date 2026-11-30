// Card update links on connected Stripe accounts. Run: npm run test:metrics
// Uses the real Stripe SDK with a fake fetch, so nothing reaches Stripe.
import { test } from "node:test";
import assert from "node:assert/strict";
import Stripe from "stripe";

import {
    createCardUpdateSession,
    describeCardUpdateError,
    getCardUpdateLoginLink,
    stripeWriteProblem,
    withCardUpdateLink,
} from "../src/lib/stripe-connect/cardUpdate.ts";

function fakeStripe(status, body) {
    const calls = [];
    const fetchFn = async (url, init) => {
        calls.push({ url: String(url), method: init.method, headers: new Headers(init.headers), body: String(init.body ?? "") });
        return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    };
    const stripe = new Stripe("sk_test_fake", {
        httpClient: Stripe.createFetchHttpClient(fetchFn),
        maxNetworkRetries: 0,
        telemetry: false,
    });
    return { stripe, calls };
}

const ARGS = { stripeAccount: "acct_connected", stripeCustomerId: "cus_1", returnUrl: "https://app.test/back" };

async function problemFor(status, error) {
    const { stripe } = fakeStripe(status, { error });
    try {
        await createCardUpdateSession(stripe, ARGS);
    } catch (e) {
        return describeCardUpdateError(e);
    }
    assert.fail("expected Stripe to reject");
}

test("the portal session is created on the connected account, and nothing else is called", async () => {
    const { stripe, calls } = fakeStripe(200, { id: "bps_1", object: "billing_portal.session", url: "https://billing.test/s" });
    const session = await createCardUpdateSession(stripe, ARGS);

    assert.equal(session.url, "https://billing.test/s");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "POST");
    assert.match(calls[0].url, /\/v1\/billing_portal\/sessions$/);
    assert.equal(calls[0].headers.get("stripe-account"), "acct_connected");

    const body = new URLSearchParams(calls[0].body);
    assert.equal(body.get("customer"), "cus_1");
    assert.equal(body.get("flow_data[type]"), "payment_method_update");
});

test("it never falls back to the platform account", () => {
    const { stripe, calls } = fakeStripe(200, {});
    assert.throws(() => createCardUpdateSession(stripe, { ...ARGS, stripeAccount: "" }));
    assert.equal(calls.length, 0);
});

test("only a recorded read_write grant allows writes", () => {
    const code = (stripeScope, stripeAccountId = "acct_1") => stripeWriteProblem({ stripeAccountId, stripeScope })?.code ?? null;

    assert.equal(code("read_write"), null);
    assert.equal(code("read_only"), "STRIPE_READ_ONLY");
    assert.equal(code("not_read_write"), "STRIPE_READ_ONLY");
    assert.equal(code(null), "STRIPE_SCOPE_UNKNOWN");
    assert.equal(code(""), "STRIPE_SCOPE_UNKNOWN");
    assert.equal(code("read_write", null), "STRIPE_NOT_CONNECTED");
});

test("an unconfigured portal, or one without card updates, says what to switch on", async () => {
    for (const message of [
        "No configuration provided and your live mode default configuration has not been created.",
        "This flow is not available because the payment_method_update feature is disabled.",
    ]) {
        const problem = await problemFor(400, { type: "invalid_request_error", message });
        assert.equal(problem.code, "STRIPE_PORTAL_NOT_CONFIGURED");
        assert.match(problem.message, /Customer portal/);
    }
});

test("read-only and revoked access are told apart", async () => {
    const readOnly = await problemFor(403, { type: "invalid_request_error", message: "The provided key does not have the required permissions." });
    assert.equal(readOnly.code, "STRIPE_READ_ONLY");

    const revoked = await problemFor(403, { type: "invalid_request_error", code: "account_invalid", message: "The provided key does not have access to account 'acct_connected'." });
    assert.equal(revoked.code, "STRIPE_ACCESS_REVOKED");
});

test("missing customers, other rejections and outages", async () => {
    const missing = await problemFor(400, { type: "invalid_request_error", code: "resource_missing", param: "customer", message: "No such customer: 'cus_1'" });
    assert.equal(missing.code, "STRIPE_CUSTOMER_NOT_FOUND");

    const other = await problemFor(400, { type: "invalid_request_error", param: "return_url", message: "Not a valid URL" });
    assert.equal(other.code, "STRIPE_REJECTED");

    const down = await problemFor(500, { type: "api_error", message: "boom" });
    assert.equal(down.code, "STRIPE_UNAVAILABLE");

    const limited = await problemFor(429, { type: "invalid_request_error", message: "Too many requests" });
    assert.equal(limited.code, "STRIPE_UNAVAILABLE");
});

test("errors that aren't Stripe's are left for the caller", () => {
    assert.equal(describeCardUpdateError(new Error("db down")), null);
    assert.equal(describeCardUpdateError(null), null);
});

const portal = (over = {}) => ({
    object: "list",
    has_more: false,
    data: [{
        id: "bpc_1",
        features: { payment_method_update: { enabled: true } },
        login_page: { enabled: true, url: "https://billing.test/p/login/x" },
        ...over,
    }],
});

test("the emailable link is read from the connected account, without changing anything", async () => {
    const { stripe, calls } = fakeStripe(200, portal());
    assert.deepEqual(await getCardUpdateLoginLink(stripe, "acct_connected"), { url: "https://billing.test/p/login/x" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "GET");
    assert.match(calls[0].url, /billing_portal\/configurations\?/);
    assert.equal(calls[0].headers.get("stripe-account"), "acct_connected");
    await assert.rejects(() => getCardUpdateLoginLink(stripe, ""));
    assert.equal(calls.length, 1);
});

test("no emailable link: portal missing, card updates off, or link off", async () => {
    const code = async (body) => (await getCardUpdateLoginLink(fakeStripe(200, body).stripe, "acct_1")).problem?.code;
    assert.equal(await code({ object: "list", has_more: false, data: [] }), "STRIPE_PORTAL_NOT_CONFIGURED");
    assert.equal(await code(portal({ features: { payment_method_update: { enabled: false } } })), "STRIPE_PORTAL_NOT_CONFIGURED");
    assert.equal(await code(portal({ login_page: { enabled: false, url: null } })), "STRIPE_PORTAL_LINK_OFF");
    assert.equal(await code(portal({ login_page: { enabled: true, url: null } })), "STRIPE_PORTAL_LINK_OFF");
});

test("the link goes above the sign-off, once", () => {
    const url = "https://billing.test/p/login/x";
    const out = withCardUpdateLink("Hi,\n\nText.\n\nBest,\nSam", url);
    assert.ok(out.indexOf(url) < out.indexOf("Best,"));
    assert.ok(out.endsWith("\n\nBest,\nSam"));
    assert.equal(withCardUpdateLink(out, url), out);
    assert.ok(withCardUpdateLink("No sign-off", url).endsWith(url));
});
