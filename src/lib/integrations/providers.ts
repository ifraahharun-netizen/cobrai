/**
 * Tools that bring customer data into Cobrai. Only these make a workspace
 * "live": Slack and Zapier receive alerts but supply no data, so connecting
 * them alone must not switch a workspace away from demo data.
 */
export const DATA_PROVIDERS = ["stripe", "hubspot", "salesforce"] as const;

export function isDataProvider(provider: string) {
    return (DATA_PROVIDERS as readonly string[]).includes(provider.toLowerCase());
}
