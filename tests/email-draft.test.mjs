// Claude's email drafts. Run: npm run test:metrics
// Runs the real route and Anthropic SDK with a fake fetch, so nothing reaches Claude.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

import { finishDraft, withoutUnknownLinks } from "../src/lib/emailDraft.ts";
import { withCardUpdateLink, withoutCardUpdateLink } from "../src/lib/stripe-connect/cardUpdate.ts";

const FAKES = {
    "@/lib/auth/getWorkspaceFromRequest": `export const getWorkspaceFromRequest = async () => ({ workspaceId: "ws_1" });`,
    "@/lib/auth/errors": `export class AuthError extends Error {}`,
    "@/lib/rateLimit": `export const ratelimit = { limit: async () => ({ success: globalThis.__draft.allowed, reset: 0 }) };`,
    "@/lib/ai/claudeUsage": `
        export const claudeLimitResponse = async () => globalThis.__draft.over ? Response.json({ error: "used up" }, { status: 429 }) : null;
        export const recordClaudeUsage = async (ws, type) => void globalThis.__draft.recorded.push([ws, type]);`,
};
registerHooks({
    resolve(specifier, context, next) {
        if (specifier in FAKES) return { url: `data:text/javascript,${encodeURIComponent(FAKES[specifier])}`, shortCircuit: true };
        if (specifier === "next/server") return next("next/server.js", context);
        if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
        return next(specifier, context);
    },
});

const { POST } = await import("../src/app/api/dashboard/ai/email-draft/route.ts");

const realFetch = globalThis.fetch;
const realKey = process.env.ANTHROPIC_API_KEY;
const realError = console.error;
let sent;
let reply;

beforeEach(() => {
    globalThis.__draft = { allowed: true, over: false, recorded: [] };
    process.env.ANTHROPIC_API_KEY = "fake";
    console.error = () => {};
    sent = [];
    reply = { subject: "Your recent payment", body: "Hi Acme team,\n\nYour payment didn't go through.", note: "Wrote it." };
    globalThis.fetch = async (url, init) => {
        assert.equal(new URL(String(url)).host, "api.anthropic.com");
        sent.push(JSON.parse(init.body));
        return Response.json({
            id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5",
            stop_reason: reply.refusal ? "refusal" : "end_turn", stop_sequence: null,
            content: reply.refusal ? [] : [{ type: "text", text: JSON.stringify(reply) }],
            usage: { input_tokens: 1, output_tokens: 1 },
        });
    };
});
afterEach(() => {
    globalThis.fetch = realFetch;
    console.error = realError;
    if (realKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = realKey;
});

const BODY = {
    account: { name: "Acme", opportunity: "Billing recovery", reason: "Latest invoice failed.", suggestedAction: "Email a link" },
    senderName: "Sam", companyName: "Us Ltd", subject: "Hello", message: "Hi", cardLink: true, instruction: "Make it shorter", earlier: ["Write it"],
};
async function ask(body = BODY) {
    const res = await POST(new Request("https://app.test/api", { method: "POST", body: JSON.stringify(body) }));
    return { status: res.status, json: await res.json() };
}

test("draft: Claude gets the account and request; the answer gets the workspace's sign-off and is counted", async () => {
    const { status, json } = await ask();
    assert.equal(status, 200);
    assert.equal(json.subject, "Your recent payment");
    assert.ok(json.message.endsWith("\n\nBest,\nSam\nUs Ltd"));
    assert.equal(json.note, "Wrote it.");
    assert.deepEqual(globalThis.__draft.recorded, [["ws_1", "email_draft"]]);

    const [request] = sent;
    assert.equal(request.model, "claude-opus-5-5");
    const text = request.messages[0].content;
    for (const part of ["Acme", "Latest invoice failed.", "Make it shorter", "- Write it"]) assert.ok(text.includes(part), part);
});

test("draft: a link Claude made up never reaches the email", async () => {
    reply.body = "Hi Acme team,\n\nPay here: https://evil.test/pay\n\nBook at https://ok.test/call.";
    const { json } = await ask({ ...BODY, instruction: "Add https://ok.test/call" });
    assert.ok(!json.message.includes("evil.test"));
    assert.ok(json.message.includes("https://ok.test/call"));
});

test("draft: over the limit, too fast or a bad request never calls Claude", async () => {
    globalThis.__draft.over = true;
    assert.equal((await ask()).status, 429);
    globalThis.__draft.over = false;
    globalThis.__draft.allowed = false;
    assert.equal((await ask()).status, 429);
    globalThis.__draft.allowed = true;
    assert.equal((await ask({ ...BODY, instruction: " " })).status, 400);
    assert.equal((await ask({ ...BODY, instruction: "x".repeat(501) })).status, 400);
    assert.equal((await ask({})).status, 400);
    assert.deepEqual(sent, []);
    assert.deepEqual(globalThis.__draft.recorded, []);
});

test("draft: a refusal or an empty answer is an error, not an empty email", async () => {
    reply = { refusal: true };
    assert.equal((await ask()).status, 422);
    reply = { subject: " ", body: "Hi", note: "" };
    assert.equal((await ask()).status, 500);
    assert.deepEqual(globalThis.__draft.recorded, []);
});

test("draft: one sign-off, whatever Claude ends with", () => {
    const finish = (body) => finishDraft({ body, allowedLinksIn: "", senderName: "Sam", companyName: "Us Ltd" });
    for (const end of ["", "\n\nBest,\nSam", "\n\nKind regards,\nSam\nUs Ltd", "\n\nThanks,"]) {
        assert.equal(finish(`Hi,\n\nText.${end}`), "Hi,\n\nText.\n\nBest,\nSam\nUs Ltd");
    }
    assert.ok(finish("Thanks for being a customer.\n\nText.").startsWith("Thanks for being a customer."));
    assert.ok(finish("x".repeat(5000)).length <= 2000);
    assert.equal(withoutUnknownLinks("a\nwww.bad.test\nb", ""), "a\nb");
});

test("draft: the card link comes out before Claude and goes back once", () => {
    const url = "https://billing.test/p/login/x";
    const message = "Hi,\n\nText.\n\nBest,\nSam";
    const withLink = withCardUpdateLink(message, url);
    assert.equal(withoutCardUpdateLink(withLink, url), message);
    assert.equal(withCardUpdateLink(withoutCardUpdateLink(withLink, url), url), withLink);
});
