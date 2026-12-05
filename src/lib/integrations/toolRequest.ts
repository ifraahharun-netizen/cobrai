/** Shared by the tools Cobrai reads from (support and usage). No database. */

/** A message that is safe to show the customer. */
export class ToolError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ToolError";
    }
}

const TIMEOUT_MS = 20_000;
const MAX_RETRIES = 2;
const MAX_WAIT_S = 30;

/** One JSON request: no redirects, a timeout, and a short wait when rate limited. */
export async function toolRequest(name: string, url: string, init: RequestInit = {}, timeoutMs = TIMEOUT_MS) {
    for (let attempt = 0; ; attempt += 1) {
        let res: Response;
        try {
            res = await fetch(url, {
                ...init,
                redirect: "error",
                cache: "no-store",
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch {
            // Never include the fetch error: it can carry the URL or headers.
            throw new ToolError(`Could not reach ${name}. Check the details and try again.`);
        }
        if (res.status === 429 && attempt < MAX_RETRIES) {
            const wait = Math.min(Math.max(Number(res.headers.get("retry-after")) || 10, 1), MAX_WAIT_S);
            await new Promise((resolve) => setTimeout(resolve, wait * 1000));
            continue;
        }
        const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
        return { status: res.status, ok: res.ok, data };
    }
}

export function toolFailed(name: string, status: number, reading: string) {
    if (status === 401) return new ToolError(`${name} no longer accepts this connection. Disconnect and connect it again.`);
    if (status === 403) return new ToolError(`${name} didn't give permission to read ${reading}.`);
    if (status === 429) return new ToolError(`${name} is limiting requests. Cobrai will try again later.`);
    return new ToolError(`${name} returned an error (${status}). Try again in a few minutes.`);
}
