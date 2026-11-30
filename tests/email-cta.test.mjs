// The buttons and footer on retention emails. Run: npm run test:metrics
// Runs the real send-email route with fakes, so no email is sent.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

import { buildEmail, parseEmailButton, parseEmailExtras } from "../src/lib/emailCta.ts";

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

const INK = "#1f1e1d";

test("email extras: buttons and footer reach the customer, in text and HTML, and are saved", async () => {
    const extras = {
        buttons: [{ text: "Update card", url: "https://pay.test/x?a=1&b=2" }, { text: "Book a call", url: "https://cal.test/" }],
        color: "#2563eb",
        footer: "Us Ltd\nYou're a customer.",
    };
    assert.equal((await send({ extras })).status, 200);
    const [mail] = globalThis.__sent;
    assert.equal(mail.text, "Hi,\nText\n\nUpdate card: https://pay.test/x?a=1&b=2\nBook a call: https://cal.test/\n\n--\nUs Ltd\nYou're a customer.");
    assert.match(mail.html, /href="https:\/\/pay\.test\/x\?a=1&amp;b=2"[^>]*background:#2563eb[^>]*>Update card<\/a>/);
    assert.match(mail.html, /href="https:\/\/cal\.test\/"[^>]*>Book a call<\/a>/);
    assert.match(mail.html, /Us Ltd<br>You&#39;re a customer\./);
    assert.equal(saved[0].body, mail.text);
    assert.deepEqual(saved[0].metadata.extras, extras);
});

test("email extras: without any, the email is plain text, exactly as before", async () => {
    for (const extra of [{}, { extras: null }, { extras: { buttons: [], footer: "  " } }]) await send(extra);
    assert.equal(globalThis.__sent.length, 3);
    for (const mail of globalThis.__sent) {
        assert.equal(mail.text, "Hi,\nText");
        assert.ok(!("html" in mail));
    }
});

test("email extras: a footer alone works", () => {
    const { text, html } = buildEmail("Hi", { buttons: [], color: INK, footer: "Us Ltd" });
    assert.equal(text, "Hi\n\n--\nUs Ltd");
    assert.ok(html.includes("Us Ltd") && !html.includes("<a "));
});

test("email extras: an unsafe link, bad button or long footer sends nothing", async () => {
    const button = (url, text = "x") => ({ buttons: [{ text, url }] });
    const bad = [
        button("javascript:alert(1)"), button("data:text/html,x"), button("//evil.test"), button("not a link"),
        button("https://bank.test@evil.test"), button("https://a.test/" + "a".repeat(2000)), button(""), button(undefined),
        button("https://a.test", ""), button("https://a.test", "a".repeat(61)),
        { buttons: "https://a.test" }, { buttons: [null] },
        { buttons: Array(3).fill({ text: "x", url: "https://a.test" }) },
        { footer: "x".repeat(401) },
    ];
    for (const extras of bad) {
        const { status, json } = await send({ extras });
        assert.equal(status, 400, JSON.stringify(extras).slice(0, 80));
        assert.equal(json.code, "INVALID_EXTRAS");
    }
    assert.deepEqual(globalThis.__sent, []);
    assert.deepEqual(saved, []);
});

test("email extras: only listed colours are used", () => {
    assert.equal(parseEmailExtras({ color: `red;background:url(https://evil.test)` }).value.color, INK);
    assert.equal(parseEmailExtras({ color: "#15803d" }).value.color, "#15803d");
});

test("email extras: recipient and duplicate checks still apply", async () => {
    const extras = { buttons: [{ text: "x", url: "https://a.test" }] };
    assert.equal((await send({ extras, to: "other@acme.test" })).json.code, "RECIPIENT_MISMATCH");
    duplicate = { id: "old" };
    assert.equal((await send({ extras })).json.code, "DUPLICATE_EMAIL_BLOCKED");
    assert.deepEqual(globalThis.__sent, []);
});

test("email extras: HTML in the message, button, link or footer is escaped", () => {
    const { value } = parseEmailButton({ text: `<b>"Go"</b>`, url: `https://a.test/?q="><script>x</script>` });
    const { html } = buildEmail(`<img src=x onerror=alert(1)>\n"quoted" & more`, { buttons: [value], color: INK, footer: "<script>x</script>" });
    assert.ok(!/<(script|img|b)\b(?!r)/i.test(html));
    assert.match(html, /&lt;img src=x/);
    assert.match(html, /<br>&quot;quoted&quot; &amp; more/);
});

test("email extras: line breaks can't add lines, and message links stay clickable", () => {
    assert.equal(parseEmailButton({ text: "Book\r\n a call", url: "https://a.test" }).value.text, "Book a call");
    const { html } = buildEmail("See https://a.test/x?a=1&b=2.\nBye", { buttons: [], color: INK, footer: "x" });
    assert.ok(html.includes(`<a href="https://a.test/x?a=1&amp;b=2" style="color:${INK}">https://a.test/x?a=1&amp;b=2</a>.<br>Bye`));
});
