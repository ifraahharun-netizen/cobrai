// Asks Claude for an email from the browser. Claude never sees or writes the
// card update link: it's taken out of the message, then put back.
import { withCardUpdateLink, withoutCardUpdateLink } from "@/lib/stripe-connect/cardUpdate";

export type ClaudeDraft = { subject: string; message: string; note: string };

export async function requestEmailDraft(args: {
    token: string;
    account: { name: string; opportunity: string; reason: string; suggestedAction: string };
    senderName: string;
    companyName: string;
    subject: string;
    message: string;
    /** Read before and after: the link can arrive while Claude is writing. */
    cardLink: () => string | null;
    /** True when the link is on a button, so it doesn't go back in the message. */
    cardOnButton: boolean;
    instruction: string;
    earlier: string[];
}): Promise<ClaudeDraft> {
    const { account } = args;
    const link = args.cardLink();

    const res = await fetch("/api/dashboard/ai/email-draft", {
        method: "POST",
        cache: "no-store",
        headers: { Authorization: `Bearer ${args.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
            account: {
                name: account.name.slice(0, 120),
                opportunity: account.opportunity.slice(0, 60),
                reason: account.reason.slice(0, 400),
                suggestedAction: account.suggestedAction.slice(0, 400),
            },
            senderName: args.senderName.slice(0, 80),
            companyName: args.companyName.slice(0, 120),
            subject: args.subject,
            message: link ? withoutCardUpdateLink(args.message, link) : args.message,
            cardLink: Boolean(link),
            instruction: args.instruction,
            earlier: args.earlier,
        }),
    });
    const json = await res.json().catch(() => null);

    if (!res.ok || !json?.subject || !json?.message) {
        throw new Error(json?.error || "Claude could not write that right now. Please try again.");
    }

    const linkNow = args.cardLink();
    return {
        subject: json.subject,
        message: linkNow && !args.cardOnButton ? withCardUpdateLink(json.message, linkNow) : json.message,
        note: json.note ?? "",
    };
}
