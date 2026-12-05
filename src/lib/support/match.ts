/** Matches people (ticket requesters, product users) to Cobrai customers. Pure module. */

// Addresses here say nothing about the company, so only exact emails count.
const PERSONAL_DOMAINS = new Set([
    "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com", "msn.com",
    "yahoo.com", "yahoo.co.uk", "ymail.com", "icloud.com", "me.com", "mac.com", "aol.com", "proton.me",
    "protonmail.com", "gmx.com", "gmx.de", "mail.com", "zoho.com", "fastmail.com", "btinternet.com",
]);

export type MatchableCustomer = { id: string; email: string | null; website: string | null };

function emailDomain(email: string | null | undefined) {
    return email?.split("@")[1]?.trim().toLowerCase() || null;
}

function siteDomain(website: string | null) {
    return (
        website?.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").split(/[/:?#]/)[0] || null
    );
}

/**
 * Finds the customer an email belongs to. An exact email wins; otherwise the
 * email's company domain, but only if it points to a single customer.
 */
export function customerMatcher(customers: MatchableCustomer[]): (email: string) => string | null {
    const byEmail = new Map<string, Set<string>>();
    const byDomain = new Map<string, Set<string>>();
    const add = (map: Map<string, Set<string>>, key: string | null, id: string) => {
        if (!key) return;
        const ids = map.get(key) ?? new Set<string>();
        map.set(key, ids.add(id));
    };
    for (const c of customers) {
        add(byEmail, c.email?.trim().toLowerCase() || null, c.id);
        for (const domain of [emailDomain(c.email), siteDomain(c.website)]) {
            if (domain && !PERSONAL_DOMAINS.has(domain)) add(byDomain, domain, c.id);
        }
    }

    return (email) => {
        const ids = byEmail.get(email) ?? byDomain.get(emailDomain(email) ?? "");
        // Two customers fit: better no match than the wrong one.
        if (ids?.size !== 1) return null;
        const [id] = ids;
        return id;
    };
}

/** Unresolved tickets per customer id. */
export function matchTickets(counts: Map<string, number>, customers: MatchableCustomer[]): Record<string, number> {
    const match = customerMatcher(customers);
    const out: Record<string, number> = {};
    for (const [email, count] of counts) {
        const id = match(email);
        if (id) out[id] = (out[id] ?? 0) + count;
    }
    return out;
}
