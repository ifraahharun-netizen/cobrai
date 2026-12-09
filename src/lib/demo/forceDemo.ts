/**
 * Local dev shows demo data by default. Set COBRAI_FORCE_DEMO=false to run the
 * live path locally (e.g. against a Stripe test-mode connected account);
 * COBRAI_FORCE_DEMO=true forces demo data anywhere.
 */
export function isDemoForced() {
    const value = process.env.COBRAI_FORCE_DEMO?.trim().toLowerCase();
    return value === "true" || (value !== "false" && process.env.NODE_ENV === "development");
}
