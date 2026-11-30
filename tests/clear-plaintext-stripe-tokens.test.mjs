// The one-off token cleanup. Run: npm run test:metrics. No database is used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clearSql, countSql, parseArgs, run, unknownSql } from "../scripts/clear-plaintext-stripe-tokens.mjs";

const URL_ = "postgresql://user:secretpw@db.test:5432/app";

function fakePrisma(counts) {
    const executed = [];
    return {
        executed,
        $queryRawUnsafe: async (sql) => {
            assert.match(sql, /^SELECT count/);
            const n = sql.includes("<> 'v1:'") ? 0 : executed.length ? 0 : counts;
            return [{ n }];
        },
        $executeRawUnsafe: async (sql) => (executed.push(sql), counts),
        $transaction: (ops) => Promise.all(ops),
    };
}

test("token cleanup: counts only unless --apply names the right host", () => {
    assert.deepEqual(parseArgs([], URL_), { host: "db.test", apply: false });
    assert.deepEqual(parseArgs(["--apply", "--host=db.test"], URL_), { host: "db.test", apply: true });
    assert.throws(() => parseArgs(["--apply"], URL_), /--host=db.test/);
    assert.throws(() => parseArgs(["--apply", "--host=other"], URL_), /--host=db.test/);
    assert.throws(() => parseArgs(["--aply"], URL_), /Unknown argument/);
    assert.throws(() => parseArgs([], undefined), /DATABASE_URL/);
});

test("token cleanup: a count changes nothing and prints no password", async () => {
    const prisma = fakePrisma(2);
    const lines = [];
    await run(prisma, parseArgs([], URL_), (l) => lines.push(l));
    assert.deepEqual(prisma.executed, []);
    assert.ok(!lines.join().includes("secretpw"));
    assert.match(lines.join("\n"), /Nothing changed/);
});

test("token cleanup: --apply clears four columns, Stripe rows only", async () => {
    const prisma = fakePrisma(1);
    const result = await run(prisma, parseArgs(["--apply", "--host=db.test"], URL_), () => {});
    assert.equal(result.cleared, 4);
    assert.equal(prisma.executed.length, 4);
    for (const sql of prisma.executed) {
        assert.match(sql, /^UPDATE .* = NULL WHERE .*left\(.*IN \('sk_', 'rk_', 'rt_'\)$/);
        if (sql.includes('"integrations"')) assert.match(sql, /provider = 'stripe'/);
    }
});

test("token cleanup: no LIKE, so an underscore is never a wildcard", () => {
    const t = { table: "workspace", column: "stripeAccessTokenEnc" };
    for (const sql of [countSql(t), clearSql(t), unknownSql(t)]) assert.ok(!/LIKE/i.test(sql));
});
