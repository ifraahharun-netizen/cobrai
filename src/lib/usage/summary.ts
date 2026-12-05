/** Turns per-user usage into per-customer usage. Pure module. */
import { customerMatcher, type MatchableCustomer } from "@/lib/support/match";
import { addUsage, type UsageByEmail, type UserUsage } from "@/lib/usage/tools";

const DAY_MS = 86_400_000;
// Fewer events than this and a "drop" is noise.
const MIN_EVENTS_FOR_CHANGE = 20;

/** Stored per customer in Integration.metadata.usage. */
export type CustomerUsage = {
    activeDays7d: number;
    activeDays30d: number;
    /** Last 14 full days against the 14 before, in percent. Null when there's too little to compare. */
    changePct: number | null;
    /** ISO date; the day, not the minute. */
    lastActiveAt: string;
};

export function summariseUsage(
    byEmail: UsageByEmail,
    customers: MatchableCustomer[],
    previous: Record<string, CustomerUsage>,
    now = Date.now()
): Record<string, CustomerUsage> {
    const match = customerMatcher(customers);
    const totals = new Map<string, UserUsage>();
    for (const [email, usage] of byEmail) {
        const id = match(email);
        if (!id || !usage.days.size) continue;
        const total = totals.get(id) ?? { days: new Set<number>(), current: 0, previous: 0 };
        addUsage(total, usage);
        totals.set(id, total);
    }

    const today = Math.floor(now / DAY_MS) * DAY_MS;
    const out: Record<string, CustomerUsage> = {};
    for (const [id, { days, current, previous: before }] of totals) {
        out[id] = {
            activeDays7d: [...days].filter((d) => d < 7).length,
            activeDays30d: days.size,
            changePct: before >= MIN_EVENTS_FOR_CHANGE ? Math.round(((current - before) / before) * 100) : null,
            lastActiveAt: new Date(today - Math.min(...days) * DAY_MS).toISOString(),
        };
    }

    // Seen before but not in the last 30 days: they've gone quiet. A customer
    // never seen stays unknown, because Cobrai may just not recognise its users.
    const known = new Set(customers.map((c) => c.id));
    for (const [id, last] of Object.entries(previous)) {
        if (out[id] || !known.has(id)) continue;
        out[id] = { activeDays7d: 0, activeDays30d: 0, changePct: null, lastActiveAt: last.lastActiveAt };
    }
    return out;
}
