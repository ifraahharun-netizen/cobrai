/**
 * Mixpanel and PostHog: the tools Cobrai reads product usage from. This module
 * talks to its API only; it never touches the database.
 *
 * Results are complete or they fail: usage from half the events would look
 * like a drop and mark healthy customers as at risk.
 */
import { ToolError, toolFailed, toolRequest } from "@/lib/integrations/toolRequest";

export const USAGE_TOOLS = ["mixpanel", "posthog"] as const;
export type UsageTool = (typeof USAGE_TOOLS)[number];
export const USAGE_TOOL_NAMES: Record<UsageTool, string> = { mixpanel: "Mixpanel", posthog: "PostHog" };

export function isUsageTool(value: string): value is UsageTool {
    return (USAGE_TOOLS as readonly string[]).includes(value);
}

// Our server calls these hosts with the customer's key, so nothing else is allowed.
const HOSTS = {
    mixpanel: { us: "mixpanel.com", eu: "eu.mixpanel.com", in: "in.mixpanel.com" },
    posthog: { us: "us.posthog.com", eu: "eu.posthog.com" },
} as const;
const MIXPANEL_EXPORT_HOSTS = { us: "data.mixpanel.com", eu: "data-eu.mixpanel.com", in: "data-in.mixpanel.com" };

export function isUsageRegion<T extends UsageTool>(tool: T, value: unknown): value is keyof (typeof HOSTS)[T] & string {
    return typeof value === "string" && Object.hasOwn(HOSTS[tool], value);
}

const DAY_MS = 86_400_000;
/** Days of history read, today included as day 0. */
export const USAGE_DAYS = 30;

/** Events in the last 14 full days and the 14 before; days used, counted back from today (0). */
export type UserUsage = { days: Set<number>; current: number; previous: number };
export type UsageByEmail = Map<string, UserUsage>;

function emptyUsage(): UserUsage {
    return { days: new Set(), current: 0, previous: 0 };
}

export function addUsage(into: UserUsage, from: UserUsage) {
    for (const day of from.days) into.days.add(day);
    into.current += from.current;
    into.previous += from.previous;
}

function merge(map: UsageByEmail, email: unknown, usage: UserUsage) {
    if (typeof email !== "string" || !email.includes("@")) return;
    const key = email.trim().toLowerCase();
    const existing = map.get(key) ?? emptyUsage();
    addUsage(existing, usage);
    map.set(key, existing);
}

function recordEvent(usage: UserUsage, daysAgo: number) {
    usage.days.add(daysAgo);
    if (daysAgo >= 1 && daysAgo <= 14) usage.current += 1;
    else if (daysAgo >= 15 && daysAgo <= 28) usage.previous += 1;
}

// ---------------------------------------------------------------------------
// Mixpanel: raw events from a service account, then emails from user profiles.

export type MixpanelCredentials = {
    region: keyof (typeof HOSTS)["mixpanel"];
    projectId: string;
    username: string;
    secret: string;
};

const EXPORT_TIMEOUT_MS = 150_000;
const EXPORT_MAX_BYTES = 500_000_000;
const PROFILE_BATCH = 1000;
// Mixpanel allows 60 profile queries an hour; leave room for a manual sync.
const PROFILE_MAX_BATCHES = 25;
// Not something a user did in the product.
const IGNORED_EVENTS = new Set(["$identify", "$merge", "$create_alias", "$experiment_started"]);

function mixpanelAuth({ username, secret }: MixpanelCredentials) {
    return `Basic ${Buffer.from(`${username}:${secret}`).toString("base64")}`;
}

function isoDay(time: number) {
    return new Date(time).toISOString().slice(0, 10);
}

async function mixpanelEmails(credentials: MixpanelCredentials, ids: string[]) {
    const { region, projectId } = credentials;
    const { ok, status, data } = await toolRequest(
        "Mixpanel",
        `https://${HOSTS.mixpanel[region]}/api/query/engage?project_id=${encodeURIComponent(projectId)}`,
        {
            method: "POST",
            headers: {
                Authorization: mixpanelAuth(credentials),
                Accept: "application/json",
                "Content-Type": "application/x-www-form-urlencoded",
            },
            body: new URLSearchParams({
                distinct_ids: JSON.stringify(ids),
                output_properties: JSON.stringify(["$email"]),
            }).toString(),
        },
        60_000
    );
    if (!ok) throw toolFailed("Mixpanel", status, "user profiles");
    const results = Array.isArray(data?.results) ? (data.results as Array<Record<string, unknown>>) : [];
    return results.map((r) => ({
        id: String(r.$distinct_id ?? ""),
        email: (r.$properties as { $email?: unknown } | undefined)?.$email,
    }));
}

async function mixpanelExport(credentials: MixpanelCredentials, fromDate: string, toDate: string, limit?: number) {
    const { region, projectId } = credentials;
    if (!isUsageRegion("mixpanel", region)) throw toolFailed("Mixpanel", 401, "events");
    const params = new URLSearchParams({ project_id: projectId, from_date: fromDate, to_date: toDate });
    if (limit) params.set("limit", String(limit));
    let res: Response;
    try {
        res = await fetch(`https://${MIXPANEL_EXPORT_HOSTS[region]}/api/2.0/export?${params}`, {
            headers: { Authorization: mixpanelAuth(credentials), Accept: "text/plain" },
            redirect: "error",
            cache: "no-store",
            signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS),
        });
    } catch {
        throw new ToolError("Could not reach Mixpanel. Check the details and try again.");
    }
    if (!res.ok) throw toolFailed("Mixpanel", res.status, "events");
    return res;
}

/** Throws unless the service account can export events and read profiles. */
export async function checkMixpanel(credentials: MixpanelCredentials) {
    const today = isoDay(Date.now());
    const res = await mixpanelExport(credentials, today, today, 1);
    await res.body?.cancel();
    await mixpanelEmails(credentials, ["cobrai-connection-check"]);
}

export async function fetchMixpanelUsage(credentials: MixpanelCredentials, now = Date.now()): Promise<UsageByEmail> {
    const today = Math.floor(now / DAY_MS);
    const res = await mixpanelExport(credentials, isoDay((today - USAGE_DAYS + 1) * DAY_MS), isoDay(now));

    const byId = new Map<string, UserUsage>();
    const readLine = (line: string) => {
        if (!line.trim()) return;
        let row: { event?: unknown; properties?: { time?: unknown; distinct_id?: unknown } };
        try {
            row = JSON.parse(line);
        } catch {
            // Mixpanel ends a failed export early; a broken line means it isn't complete.
            throw new ToolError("Mixpanel's export stopped early. Cobrai will try again later.");
        }
        const id = row.properties?.distinct_id;
        const daysAgo = today - Math.floor(Number(row.properties?.time) / 86_400);
        if (typeof row.event !== "string" || IGNORED_EVENTS.has(row.event)) return;
        if ((typeof id !== "string" && typeof id !== "number") || id === "") return;
        if (!Number.isInteger(daysAgo) || daysAgo < 0 || daysAgo >= USAGE_DAYS) return;
        const key = String(id);
        const usage = byId.get(key) ?? emptyUsage();
        recordEvent(usage, daysAgo);
        byId.set(key, usage);
    };

    // Read line by line: an export can be far bigger than memory.
    const tooMuch = new ToolError("This Mixpanel project has more events than Cobrai can read in one sync.");
    const decoder = new TextDecoder();
    let rest = "";
    let bytes = 0;
    try {
        const reader = res.body?.getReader();
        for (;;) {
            const { done, value: chunk } = reader ? await reader.read() : { done: true, value: undefined };
            if (done || !chunk) break;
            bytes += chunk.byteLength;
            if (bytes > EXPORT_MAX_BYTES) {
                await reader?.cancel();
                throw tooMuch;
            }
            const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
            rest = lines.pop() ?? "";
            for (const line of lines) readLine(line);
        }
        readLine(rest + decoder.decode());
    } catch (error) {
        if (error instanceof ToolError) throw error;
        throw tooMuch; // timed out or cut off part way
    }

    const usage: UsageByEmail = new Map();
    const unknown: string[] = [];
    for (const [id, user] of byId) {
        if (id.includes("@")) merge(usage, id, user);
        // Anonymous visitors have no profile to look up.
        else if (!id.startsWith("$device:")) unknown.push(id);
    }
    if (unknown.length > PROFILE_BATCH * PROFILE_MAX_BATCHES) {
        throw new ToolError(`Cobrai can read up to ${(PROFILE_BATCH * PROFILE_MAX_BATCHES).toLocaleString("en-GB")} active users from Mixpanel.`);
    }
    for (let i = 0; i < unknown.length; i += PROFILE_BATCH) {
        for (const { id, email } of await mixpanelEmails(credentials, unknown.slice(i, i + PROFILE_BATCH))) {
            const user = byId.get(id);
            if (user) merge(usage, email, user);
        }
    }
    return usage;
}

// ---------------------------------------------------------------------------
// PostHog: one HogQL query with a personal API key (Query read scope), which
// adds up each person's events by day inside PostHog.

export type PosthogCredentials = {
    region: keyof (typeof HOSTS)["posthog"];
    projectId: string;
    apiKey: string;
};

const POSTHOG_TIMEOUT_MS = 120_000;
// HogQL returns at most this many rows. A full page may be missing people.
const POSTHOG_MAX_ROWS = 50_000;
// Fired by the SDK itself, not by someone using the product.
const POSTHOG_IGNORED_EVENTS = ["$identify", "$set", "$groupidentify", "$create_alias", "$feature_flag_called"];

async function posthogQuery(credentials: PosthogCredentials, query: string) {
    const { region, projectId, apiKey } = credentials;
    if (!isUsageRegion("posthog", region) || !/^\d{1,12}$/.test(projectId)) throw toolFailed("PostHog", 401, "events");
    const { ok, status, data } = await toolRequest(
        "PostHog",
        `https://${HOSTS.posthog[region]}/api/projects/${projectId}/query/`,
        {
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", Accept: "application/json" },
            body: JSON.stringify({ query: { kind: "HogQLQuery", query }, name: "cobrai-usage" }),
        },
        POSTHOG_TIMEOUT_MS
    );
    if (status === 404) throw new ToolError("PostHog couldn't find that project. Check the project ID and region.");
    if (!ok) throw toolFailed("PostHog", status, "events");
    return Array.isArray(data?.results) ? (data.results as unknown[][]) : [];
}

/** Throws unless the key can query events in this project. */
export async function checkPosthog(credentials: PosthogCredentials) {
    await posthogQuery(credentials, "SELECT count() FROM events WHERE timestamp >= now() - INTERVAL 1 DAY");
}

export async function fetchPosthogUsage(credentials: PosthogCredentials): Promise<UsageByEmail> {
    const ignored = POSTHOG_IGNORED_EVENTS.map((e) => `'${e}'`).join(", ");
    // Days counted back from today (0), in UTC like Mixpanel.
    const daysAgo = "dateDiff('day', toDate(toTimeZone(timestamp, 'UTC')), toDate(toTimeZone(now(), 'UTC')))";
    const rows = await posthogQuery(
        credentials,
        `SELECT person.properties.email AS email,
                groupUniqArray(${daysAgo}) AS days,
                countIf(${daysAgo} BETWEEN 1 AND 14) AS current,
                countIf(${daysAgo} BETWEEN 15 AND 28) AS previous
         FROM events
         WHERE timestamp >= toStartOfDay(toTimeZone(now(), 'UTC')) - INTERVAL ${USAGE_DAYS - 1} DAY
           AND event NOT IN (${ignored})
           AND person.properties.email LIKE '%@%'
         GROUP BY email
         LIMIT ${POSTHOG_MAX_ROWS}`
    );
    if (rows.length >= POSTHOG_MAX_ROWS) {
        throw new ToolError(`Cobrai can read up to ${(POSTHOG_MAX_ROWS - 1).toLocaleString("en-GB")} active users from PostHog.`);
    }

    const usage: UsageByEmail = new Map();
    for (const row of rows) {
        if (!Array.isArray(row)) continue;
        const [email, days, current, previous] = row;
        const user = emptyUsage();
        for (const day of Array.isArray(days) ? days : []) {
            const n = Number(day);
            if (Number.isInteger(n) && n >= 0 && n < USAGE_DAYS) user.days.add(n);
        }
        user.current = Number(current) || 0;
        user.previous = Number(previous) || 0;
        merge(usage, email, user);
    }
    return usage;
}
