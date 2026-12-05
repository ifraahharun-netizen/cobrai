import { connectWithForm, formField } from "@/lib/integrations/connectWithForm";
import { checkZendesk, parseZendeskSubdomain } from "@/lib/support/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export function POST(req: Request) {
    return connectWithForm(req, {
        provider: "zendesk",
        name: "Zendesk",
        parse: (body) => {
            const subdomain = parseZendeskSubdomain(body.subdomain);
            const clientId = formField(body.clientId);
            const clientSecret = formField(body.clientSecret);
            if (!subdomain) return "Enter your Zendesk address, like acme.zendesk.com.";
            if (!clientId || !clientSecret) return "Enter the identifier and secret.";
            return { subdomain, clientId, clientSecret };
        },
        check: checkZendesk,
        accountName: (c) => `${c.subdomain}.zendesk.com`,
    });
}
