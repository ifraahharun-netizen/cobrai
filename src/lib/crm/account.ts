/** A CRM account as Cobrai reads it. Pure module. */

/** One account, as the CRM gave it. */
export type CrmAccount = {
    externalId: string;
    name: string;
    domain: string | null;
    /** Lifecycle stage or account type, shown as the plan. */
    stage: string | null;
    createdAt: Date | null;
    /** The CRM's last activity or change on the record. */
    activityAt: Date | null;
    /**
     * Estimated MRR in MAJOR units, or null when the CRM has no figure to use.
     * Null leaves an existing customer's MRR alone.
     */
    estimatedMrrMajor: number | null;
};

export function toDateOrNull(value?: string | null) {
    if (!value) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
}
