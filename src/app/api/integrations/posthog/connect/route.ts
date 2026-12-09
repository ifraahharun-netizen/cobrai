import { connectWithForm, formField } from "@/lib/integrations/connectWithForm";
import { checkPosthog, isUsageRegion } from "@/lib/usage/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export function POST(req: Request) {
    return connectWithForm(req, {
        provider: "posthog",
        name: "PostHog",
        parse: (body) => {
            const { region } = body;
            const projectId = formField(body.projectId);
            const apiKey = formField(body.apiKey);
            if (!isUsageRegion("posthog", region)) return "Choose your PostHog region.";
            if (!/^\d{1,12}$/.test(projectId)) return "Enter your project ID. It's a number.";
            // Project API keys (phc_) can only send events, not read them.
            if (apiKey.startsWith("phc_")) return "That's a project API key. Create a personal API key (it starts phx_).";
            if (!/^phx_[A-Za-z0-9_-]{10,200}$/.test(apiKey)) return "Enter your personal API key. It starts phx_.";
            return { region, projectId, apiKey };
        },
        check: checkPosthog,
        accountName: (c) => `Project ${c.projectId}`,
    });
}
