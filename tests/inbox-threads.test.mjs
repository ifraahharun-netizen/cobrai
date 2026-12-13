// Inbox thread rules. Run: npm run test:metrics (runs everything in tests/).
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// lib/inbox.ts imports the demo story without an extension; it isn't used here.
registerHooks({
    resolve(specifier, context, next) {
        if (specifier === "./demo/story") {
            return { url: `data:text/javascript,${encodeURIComponent("export const getDemoAccounts = () => [];")}`, shortCircuit: true };
        }
        return next(specifier, context);
    },
});

const { buildThreads, needsReplyFor, threadInFolder, threadKeyFor } = await import("../src/lib/inbox.ts");

const KEY = threadKeyFor("sam@acme.com", "Your renewal");

function message(id, direction, status, hoursAgo) {
    return {
        id,
        threadKey: KEY,
        customerId: "c1",
        customerName: "Acme",
        direction,
        source: direction === "inbound" ? "inbox" : "retention",
        fromEmail: direction === "inbound" ? "sam@acme.com" : "success@us.com",
        fromName: null,
        toEmail: direction === "inbound" ? "success@us.com" : "sam@acme.com",
        subject: direction === "inbound" ? "Re: Your renewal" : "Your renewal",
        bodyText: id,
        createdAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(),
        status,
        read: true,
    };
}

test("a reply that was only saved, or failed, still needs a reply", () => {
    for (const status of ["not_sent", "failed"]) {
        const [thread] = buildThreads([
            message("sent", "outbound", "sent", 10),
            message("question", "inbound", "received", 5),
            message("draft", "outbound", status, 1),
        ]);
        assert.equal(thread.needsReply, true, status);
        assert.equal(threadInFolder(thread, "needsReply"), true, status);
    }
});

test("a reply that went out answers the customer", () => {
    const [thread] = buildThreads([
        message("question", "inbound", "received", 5),
        message("answer", "outbound", "sent", 1),
    ]);
    assert.equal(thread.needsReply, false);
});

test("a failed email is in Failed, not in Sent, no reply", () => {
    const [failed] = buildThreads([message("bounce", "outbound", "failed", 3)]);
    assert.equal(threadInFolder(failed, "failed"), true);
    assert.equal(threadInFolder(failed, "sent"), false);

    const [sent] = buildThreads([message("ok", "outbound", "sent", 3)]);
    assert.equal(threadInFolder(sent, "sent"), true);
});

test("sending a saved reply again answers the customer", () => {
    const before = [
        { direction: "inbound", status: "received" },
        { direction: "outbound", status: "not_sent" },
    ];
    assert.equal(needsReplyFor(before), true);
    assert.equal(needsReplyFor([before[0], { direction: "outbound", status: "sent" }]), false);
});

test("an email saved while sending was off isn't in Sent, no reply", () => {
    const [thread] = buildThreads([message("dry", "outbound", "not_sent", 3)]);
    assert.equal(threadInFolder(thread, "sent"), false);
    assert.equal(threadInFolder(thread, "all"), true);
});
