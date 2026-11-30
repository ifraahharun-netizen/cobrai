/**
 * Clears Stripe tokens that were saved unencrypted before PR 21.
 *
 * Nothing live reads these tokens (sync, webhook and card links use the platform
 * key plus stripeAccountId), so connections keep working. Encrypted values and
 * HubSpot rows are never touched.
 *
 * Count only (changes nothing):
 *   node --env-file=<env file> scripts/clear-plaintext-stripe-tokens.mjs
 * Clear, naming the database host the count printed:
 *   node --env-file=<env file> scripts/clear-plaintext-stripe-tokens.mjs --apply --host=<host>
 */
import { pathToFileURL } from "node:url";

// left() and not LIKE: "_" is a wildcard in LIKE. Encrypted values are "v1:" or
// base64, which has no underscore, so they can never match.
const PLAIN = (column) => `left("${column}", 3) IN ('sk_', 'rk_', 'rt_')`;

const TARGETS = [
    { table: "workspace", column: "stripeAccessTokenEnc" },
    { table: "workspace", column: "stripeRefreshTokenEnc" },
    { table: "integrations", column: "accessTokenEnc", filter: `provider = 'stripe'` },
    { table: "integrations", column: "refreshTokenEnc", filter: `provider = 'stripe'` },
];

const where = (t) => [t.filter, PLAIN(t.column)].filter(Boolean).join(" AND ");

export const countSql = (t) => `SELECT count(*)::int AS n FROM "${t.table}" WHERE ${where(t)}`;
export const clearSql = (t) => `UPDATE "${t.table}" SET "${t.column}" = NULL WHERE ${where(t)}`;
// Set, but neither plain Stripe tokens nor today's "v1:" encryption.
export const unknownSql = (t) =>
    `SELECT count(*)::int AS n FROM "${t.table}" WHERE ${[t.filter, `"${t.column}" IS NOT NULL`, `"${t.column}" <> ''`, `NOT ${PLAIN(t.column)}`, `left("${t.column}", 3) <> 'v1:'`].filter(Boolean).join(" AND ")}`;

export function parseArgs(argv, databaseUrl) {
    if (!databaseUrl) throw new Error("DATABASE_URL is not set. Pass it with --env-file.");
    const host = new URL(databaseUrl).hostname;
    const apply = argv.includes("--apply");
    const named = argv.find((a) => a.startsWith("--host="))?.slice("--host=".length);
    const unknown = argv.filter((a) => a !== "--apply" && !a.startsWith("--host="));
    if (unknown.length) throw new Error(`Unknown argument: ${unknown.join(" ")}`);
    if (apply && named !== host) {
        throw new Error(`To clear tokens, add --host=${host} to confirm the database.`);
    }
    return { host, apply };
}

/** Prints counts only, never a token. */
export async function run(prisma, { host, apply }, log = console.log) {
    log(`Database: ${host}`);
    let total = 0;
    for (const t of TARGETS) {
        const [{ n }] = await prisma.$queryRawUnsafe(countSql(t));
        const [{ n: unknown }] = await prisma.$queryRawUnsafe(unknownSql(t));
        total += n;
        log(`${t.table}.${t.column}: ${n} unencrypted${unknown ? `, ${unknown} in an older format (left alone)` : ""}`);
    }

    if (!apply) {
        log(total ? `Nothing changed. To clear these: --apply --host=${host}` : "Nothing to clear.");
        return { total, cleared: 0 };
    }

    const results = await prisma.$transaction(TARGETS.map((t) => prisma.$executeRawUnsafe(clearSql(t))));
    const cleared = results.reduce((a, b) => a + b, 0);
    log(`Cleared ${cleared}.`);

    for (const t of TARGETS) {
        const [{ n }] = await prisma.$queryRawUnsafe(countSql(t));
        if (n) throw new Error(`${t.table}.${t.column} still has ${n} unencrypted`);
    }
    return { total, cleared };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        // Before Prisma loads, as it would fill DATABASE_URL from .env by itself.
        const options = parseArgs(process.argv.slice(2), process.env.DATABASE_URL);
        const { PrismaClient } = await import("@prisma/client");
        const prisma = new PrismaClient();
        try {
            await run(prisma, options);
        } finally {
            await prisma.$disconnect();
        }
    } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
}
