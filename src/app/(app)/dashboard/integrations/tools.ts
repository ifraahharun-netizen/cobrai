import type { IconType } from "react-icons";
import {
    SiGmail,
    SiGoogleanalytics,
    SiHubspot,
    SiIntercom,
    SiMixpanel,
    SiPosthog,
    SiPaddle,
    SiQuickbooks,
    SiResend,
    SiSalesforce,
    SiSlack,
    SiStripe,
    SiZapier,
    SiZendesk,
} from "react-icons/si";

export type ToolCategory = "Customer data" | "Support" | "Alerts" | "Product usage";

/**
 * How a tool connects:
 * - oauth: sign in on the provider's site
 * - webhook: paste a webhook URL; Cobrai sends alerts to it
 * - form: enter connection details; Cobrai reads from it
 * - domain: verify a sending domain in Settings
 * - soon: Cobrai can't connect to it yet
 */
// "signin": an address in the form, then the tool's own sign-in page.
type ConnectMethod = "oauth" | "signin" | "webhook" | "form" | "domain" | "soon";

export type ToolField = {
    name: string;
    label: string;
    type: "url" | "text" | "password" | "select";
    options?: Array<{ value: string; label: string }>;
    placeholder?: string;
};

export type ToolInfo = {
    key: string;
    name: string;
    desc: string;
    category: ToolCategory;
    method: ConnectMethod;
    Icon: IconType;
    colour: string;
    /** Shown on the card, without https://. */
    website?: string;
    /** What Cobrai reads from or sends to the tool. */
    signals: string[];
    /** Webhook and form tools only: where to get the details, and what to enter. */
    steps?: string[];
    fields?: ToolField[];
};

export const CATEGORIES: Array<{ name: ToolCategory; text: string }> = [
    { name: "Customer data", text: "Where Cobrai reads your revenue, renewals and account activity." },
    { name: "Support", text: "Open tickets, often a sign an account is struggling." },
    { name: "Alerts", text: "Hear about at-risk accounts where you work." },
    { name: "Product usage", text: "Logins and feature use, often the earliest sign of churn." },
];

// The tools shown on the page for now. To bring one back, add its key here.
// Intercom is built but hidden until its app keys are set and Intercom has reviewed the app.
// Salesforce is hidden until after launch (see SALESFORCE_ENABLED in lib/salesforce/oauth.ts).
const SHOWN = ["stripe", "hubspot", "zendesk", "resend", "slack", "posthog"];

const ALL_TOOLS: ToolInfo[] = [
    { key: "stripe", name: "Stripe", website: "stripe.com", category: "Customer data", method: "oauth", Icon: SiStripe, colour: "#635bff", desc: "Subscriptions, MRR, failed payments and renewals from your billing.", signals: ["Revenue", "Payment failures", "Plan changes"] },
    { key: "paddle", name: "Paddle", category: "Customer data", method: "soon", Icon: SiPaddle, colour: "#c79400", desc: "Subscriptions and payments for software businesses.", signals: ["MRR", "Renewals", "Dunning"] },
    { key: "quickbooks", name: "QuickBooks", category: "Customer data", method: "soon", Icon: SiQuickbooks, colour: "#2ca01c", desc: "Invoices, overdue payments and accounts receivable.", signals: ["Invoices", "Overdue payments"] },
    { key: "hubspot", name: "HubSpot", website: "hubspot.com", category: "Customer data", method: "oauth", Icon: SiHubspot, colour: "#ff7a59", desc: "Companies, lifecycle stage and recent CRM activity.", signals: ["Companies", "Lifecycle stage", "Last activity"] },
    { key: "intercom", name: "Intercom", website: "intercom.com", category: "Support", method: "oauth", Icon: SiIntercom, colour: "#286efa", desc: "Open conversations for each account, added to its risk score.", signals: ["Open conversations"] },
    {
        key: "zendesk", name: "Zendesk", website: "zendesk.com", category: "Support", method: "form", Icon: SiZendesk, colour: "#03363d",
        desc: "Unresolved tickets for each account, added to its risk score.", signals: ["Unresolved tickets"],
        steps: [
            "In Zendesk Admin Center, open Apps and integrations, then APIs, then OAuth clients.",
            "Add an OAuth client and set its kind to Confidential. If it asks for a redirect URL, use https://cobrai.uk.",
            "Copy the identifier and the secret (shown once) and paste them here. Cobrai only asks for read access.",
        ],
        fields: [
            { name: "subdomain", label: "Zendesk address", type: "text", placeholder: "acme.zendesk.com" },
            { name: "clientId", label: "Identifier", type: "text" },
            { name: "clientSecret", label: "Secret", type: "password" },
        ],
    },
    { key: "salesforce", name: "Salesforce", website: "salesforce.com", category: "Customer data", method: "oauth", Icon: SiSalesforce, colour: "#00a1e0", desc: "Accounts, account type and recent CRM activity.", signals: ["Accounts", "Account type", "Last activity"] },
    { key: "resend", name: "Resend", website: "resend.com", category: "Alerts", method: "domain", Icon: SiResend, colour: "#000000", desc: "Send retention emails from your own domain.", signals: ["Sending domain", "Delivery", "Opens"] },
    {
        key: "slack", name: "Slack", website: "slack.com", category: "Alerts", method: "webhook", Icon: SiSlack, colour: "#4a154b",
        desc: "Get a message in your channel when an account becomes at risk.", signals: ["At-risk alerts"],
        fields: [{ name: "webhookUrl", label: "Webhook URL", type: "url", placeholder: "https://hooks.slack.com/services/…" }],
        steps: [
            "Go to api.slack.com/apps and create an app in your workspace.",
            "Open Incoming Webhooks, turn it on and add one to a channel.",
            "Copy the webhook URL and paste it here.",
        ],
    },
    {
        key: "zapier", name: "Zapier", category: "Alerts", method: "webhook", Icon: SiZapier, colour: "#ff4f00",
        desc: "Start a Zap in thousands of apps when an account becomes at risk.", signals: ["At-risk trigger"],
        fields: [{ name: "webhookUrl", label: "Webhook URL", type: "url", placeholder: "https://hooks.zapier.com/hooks/catch/…" }],
        steps: [
            "Create a Zap and choose Webhooks by Zapier as the trigger (a paid Zapier plan).",
            "Pick Catch Hook, then copy the webhook URL.",
            "Paste it here. Cobrai sends a sample so you can map the fields.",
        ],
    },
    { key: "gmail", name: "Gmail", category: "Alerts", method: "soon", Icon: SiGmail, colour: "#ea4335", desc: "Send retention emails from your team inbox.", signals: ["Sent emails", "Replies"] },
    {
        key: "mixpanel", name: "Mixpanel", category: "Product usage", method: "form", Icon: SiMixpanel, colour: "#7856ff",
        desc: "How often each account uses your product, added to its risk score.", signals: ["Active days", "Usage change", "Last active"],
        steps: [
            "In Mixpanel, open Organization settings, then Service Accounts, and create one for your project.",
            "Copy its username and secret (shown once) and paste them here.",
            "Add your project ID, which is in project settings. Your users need an email on their profile.",
        ],
        fields: [
            { name: "region", label: "Region", type: "select", options: [{ value: "us", label: "US" }, { value: "eu", label: "EU" }, { value: "in", label: "India" }] },
            { name: "projectId", label: "Project ID", type: "text", placeholder: "1234567" },
            { name: "username", label: "Service account username", type: "text" },
            { name: "secret", label: "Service account secret", type: "password" },
        ],
    },
    { key: "posthog", name: "PostHog", website: "posthog.com", category: "Product usage", method: "oauth", Icon: SiPosthog, colour: "#f54e00", desc: "How often each account uses your product, added to its risk score.", signals: ["Active days", "Usage change", "Last active"] },
    { key: "ga4", name: "Google Analytics 4", category: "Product usage", method: "soon", Icon: SiGoogleanalytics, colour: "#e37400", desc: "Website sessions, funnels and product events.", signals: ["Sessions", "Funnels", "Events"] },
];

export const TOOLS = ALL_TOOLS.filter((tool) => SHOWN.includes(tool.key));

/** Zendesk once Cobrai's Zendesk app is set up: the address, then Zendesk's own sign-in. */
export function withSignIn(tool: ToolInfo): ToolInfo {
    if (tool.key !== "zendesk") return tool;
    return {
        ...tool,
        method: "signin",
        steps: [
            "Enter your Zendesk address.",
            "Sign in to Zendesk and allow Cobrai read-only access. A Zendesk admin needs to do this.",
        ],
        fields: tool.fields?.filter((field) => field.name === "subdomain"),
    };
}

/** Messages for the ?error= codes the connect callbacks return with. */
export function connectErrorMessage(code: string) {
    switch (code) {
        case "hubspot_oauth_error":
            return "HubSpot didn't complete the connection. Try again.";
        case "intercom_oauth_error":
            return "Intercom didn't complete the connection. Try again.";
        case "posthog_oauth_error":
            return "PostHog didn't complete the connection. Try again.";
        case "zendesk_oauth_error":
            return "Zendesk didn't complete the connection. Try again.";
        case "posthog_no_projects":
            return "That PostHog login can't see any projects. Try again and allow access to a project.";
        case "salesforce_oauth_error":
            return "Salesforce didn't complete the connection. Try again.";
        case "salesforce_no_api":
            return "Salesforce didn't allow API access. Your Salesforce edition and user need API access.";
        case "stripe_oauth_error":
            return "Stripe didn't complete the connection. Try again.";
        case "invalid_oauth_state":
            return "That connect link expired. Start again from this page.";
        case "hubspot_not_configured":
        case "intercom_not_configured":
        case "salesforce_not_configured":
        case "missing_stripe_env":
            return "This connection isn't set up on Cobrai yet. Contact support.";
        case "no_workspace":
            return "Your workspace changed while connecting. Try again.";
        default:
            return "The connection failed. Try again.";
    }
}

export type ToolStatus = {
    connected: boolean;
    /** Connected to the tool, but it needs to know which of these projects to read. */
    choices: Array<{ id: string; name: string }> | null;
    pending: boolean;
    account: string | null;
    lastSyncedAt: string | null;
    lastError: string | null;
};
