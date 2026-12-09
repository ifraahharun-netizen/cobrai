"use client";

import type { User } from "firebase/auth";

/**
 * Starts the Stripe, HubSpot, Salesforce, PostHog or Intercom connect flow for the signed-in user.
 * Sends the Firebase ID token (the server never trusts a uid from the URL),
 * then sends the browser to the provider's sign-in page.
 * Throws with a readable message when the flow can't start.
 */
export async function startIntegrationConnect(user: User, provider: "stripe" | "hubspot" | "salesforce" | "posthog" | "intercom") {
    const token = await user.getIdToken();
    const res = await fetch(`/api/integrations/${provider}/connect`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
    });
    const data = (await res.json().catch(() => null)) as { url?: string; error?: string } | null;

    if (!res.ok || !data?.url) {
        throw new Error(data?.error || `Failed to start ${{ stripe: "Stripe", hubspot: "HubSpot", salesforce: "Salesforce", posthog: "PostHog", intercom: "Intercom" }[provider]} connect.`);
    }

    window.location.href = data.url;
}

/** "Connect Zendesk": signs in to the Zendesk account at this address. */
export async function startZendeskSignIn(user: User, address: string) {
    const token = await user.getIdToken();
    const res = await fetch(`/api/integrations/zendesk/connect?subdomain=${encodeURIComponent(address)}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
    });
    const data = (await res.json().catch(() => null)) as { url?: string; error?: string } | null;
    if (!res.ok || !data?.url) throw new Error(data?.error || "Failed to start Zendesk connect.");
    window.location.href = data.url;
}
