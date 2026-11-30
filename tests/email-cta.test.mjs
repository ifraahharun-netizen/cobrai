// The call-to-action on retention emails. Run: npm run test:metrics
// Runs the real send-email route with fakes, so no email is sent.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

import { emailWithCta, parseEmailCta } from "../src/lib/emailCta.ts";

const FAKES = {
    resend: `export class Resend { emails = { send: async (m) => { globalThis.__sent.push(m); return { data: { id: "em_1" } }; } }; }`,
    "@/lib/prisma": `export const prisma = globalThis.__ctaPrisma;`,
    "@/lib/auth/getWorkspaceFromRequest": `export class AuthError extends Error {} export const getWorkspaceFromRequest = async () => ({ workspaceId: "ws_1" });`,
    "@/lib/rateLimit": `export const ratelimit = { limit: async () => ({ success: true, reset: 0 }) };`,
    "@/lib/replyDomain": `export const replyToAddressFor = () => null;`,
};
registerHooks({
    resolve(specifier, context, next) {
        if (specifier in FAKES) return { url: `data:text/javascript,${encodeURIComponent(FAKES[specifier])}`, shortCircuit: true };
        if (specifier === "next/server") return next("next/server.js", context);
        if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
        return next(specifier, context);
    },
});

let saved;
let duplicate;
globalThis.__ctaPrisma = {
    accountRisk: { findFirst: async () => ({ id: "r1", customerId: "c1", riskScore: 80, customer: { id: "c1", name: "Acme", email: "a@acme.test", mrr: 1 } }) },
    invoice: { count: async () => 0 },
    workspace: {
        findUnique: async () => ({ id: "ws_1", tier: "pro", name: "Us", senderName: "Us", senderEmail: "hi@us.test", sendingDomain: "us.test", sendingDomainStatus: "verified" }),
        update: async () => {},
    },
    actionExecution: {
        findFirst: async () => duplicate,
        create: async ({ data }) => (saved.push(data), { id: "ae_1" }),
    },
    actionOutcomeSnapshot: { create: async () => {} },
    accountTimelineEvent: { create: async () => {} },
};

const { POST } = await import("../src/app/api/automation/send-email/route.ts");

const previous = process.env.EMAIL_DELIVERY_ENABLED;
beforeEach(() => {
    globalThis.__sent = [];
    saved = [];
    duplicate = null;
    process.env.EMAIL_DELIVERY_ENABLED = "true";
});
afterEach(() => {
    if (previous === undefined) delete process.env.EMAIL_DELIVERY_ENABLED;
    else process.env.EMAIL_DELIVERY_ENABLED = previous;
});

async function send(extra = {}) {
    const res = await POST(
        new Request("https://app.test/api/automation/send-email", {
            method: "POST",
            body: JSON.stringify({ to: "a@acme.test", subject: "Hello", body: "Hi,\nText", accountId: "r1", ...extra }),
        })
    );
    return { status: res.status, json: await res.json() };
}

test("email CTA: the button reaches the customer, in text and HTML, and is saved", async () => {
    const { status } = await send({ cta: { text: "Book a call", url: "https://cal.test/x?a=1&b=2" } });
    assert.equal(status, 200);
    const [mail] = globalThis.__sent;
    assert.ok(mail.text.startsWith("Hi,\nText"));
    assert.ok(mail.text.endsWith("Book a call: https://cal.test/x?a=1&b=2"));
    assert.match(mail.html, /href="https:\/\/cal\.test\/x\?a=1&amp;b=2"[^>]*>Book a call<\/a>/);
    assert.equal(saved[0].body, mail.text);
    assert.deepEqual(saved[0].metadata.cta, { text: "Book a call", url: "https://cal.test/x?a=1&b=2" });
});

test("email CTA: without one the email is plain text, exactly as before", async () => {
    for (const extra of [{}, { cta: null }]) {
        duplicate = null;
        await send(extra);
    }
    for (const mail of globalThis.__sent) {
        assert.equal(mail.text, "Hi,\nText");
        assert.ok(!("html" in mail));
    }
    assert.equal(globalThis.__sent.length, 2);
});

test("email CTA: an unsafe link or a bad button sends nothing", async () => {
    const bad = [
        { text: "x", url: "javascript:alert(1)" },
        { text: "x", url: "data:text/html,x" },
        { text: "x", url: "//evil.test" },
        { text: "x", url: "not a link" },
        { text: "x", url: "https://bank.test@evil.test" },
        { text: "x", url: "https://a.test/" + "a".repeat(2000) },
        { text: "x", url: "" },
        { text: "x" },
        { text: "", url: "https://a.test" },
        { text: "a".repeat(61), url: "https://a.test" },
        "https://a.test",
    ];
    for (const cta of bad) {
        const { status, json } = await send({ cta });
        assert.equal(status, 400, JSON.stringify(cta));
        assert.equal(json.code, "INVALID_CTA");
    }
    assert.deepEqual(globalThis.__sent, []);
    assert.deepEqual(saved, []);
});

test("email CTA: recipient and duplicate checks still apply", async () => {
    const cta = { text: "x", url: "https://a.test" };
    assert.equal((await send({ cta, to: "other@acme.test" })).json.code, "RECIPIENT_MISMATCH");
    duplicate = { id: "old" };
    assert.equal((await send({ cta })).json.code, "DUPLICATE_EMAIL_BLOCKED");
    assert.deepEqual(globalThis.__sent, []);
});

test("email CTA: HTML in the message, button or link is escaped", () => {
    const { cta } = parseEmailCta({ text: `<b>"Go"</b>`, url: `https://a.test/?q="><script>x</script>` });
    const { html } = emailWithCta(`<img src=x onerror=alert(1)>\n"quoted" & more`, cta);
    assert.ok(!/<(script|img|b)\b/i.test(html));
    assert.match(html, /&lt;img src=x/);
    assert.match(html, /<br>&quot;quoted&quot; &amp; more/);
});

test("email CTA: line breaks can't add lines, and message links stay clickable", () => {
    assert.equal(parseEmailCta({ text: "Book\r\n a call", url: "https://a.test" }).cta.text, "Book a call");
    const { html } = emailWithCta("See https://a.test/x?a=1&b=2.\nBye", { text: "Go", url: "https://b.test/" });
    assert.ok(html.includes(`<a href="https://a.test/x?a=1&amp;b=2">https://a.test/x?a=1&amp;b=2</a>.<br>Bye`));
});
