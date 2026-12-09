/** Cobrai's own address, for links and OAuth callbacks. Pure module. */
export function appBaseUrl() {
    return (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || "https://cobrai.uk").replace(/\/$/, "");
}
