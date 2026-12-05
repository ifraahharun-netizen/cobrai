import { connectWithForm, formField } from "@/lib/integrations/connectWithForm";
import { checkMixpanel, isUsageRegion } from "@/lib/usage/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export function POST(req: Request) {
    return connectWithForm(req, {
        provider: "mixpanel",
        name: "Mixpanel",
        parse: (body) => {
            const { region } = body;
            const projectId = formField(body.projectId);
            const username = formField(body.username);
            const secret = formField(body.secret);
            if (!isUsageRegion("mixpanel", region)) return "Choose your Mixpanel region.";
            if (!/^\d{1,12}$/.test(projectId)) return "Enter your project ID. It's a number.";
            if (!username || !secret || username.includes(":")) return "Enter the service account's username and secret.";
            return { region, projectId, username, secret };
        },
        check: checkMixpanel,
        accountName: (c) => `Project ${c.projectId}`,
    });
}
