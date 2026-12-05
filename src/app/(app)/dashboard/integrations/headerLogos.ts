import type { IconType } from "react-icons";
import {
    SiAirtable, SiAsana, SiCalendly, SiClickup, SiDiscord, SiGithub, SiGitlab, SiGmail, SiGoogle,
    SiGoogleanalytics, SiGooglesheets, SiHubspot, SiIntercom, SiJira, SiLinear, SiMailchimp, SiMixpanel,
    SiNotion, SiPaddle, SiPaypal, SiQuickbooks, SiResend, SiSalesforce, SiShopify, SiSlack, SiStripe,
    SiTrello, SiTypeform, SiXero, SiZapier, SiZendesk, SiZoom,
} from "react-icons/si";

/**
 * Decoration for the page header. Most of these can't be connected yet, so the
 * wording beside them must not say they can; "Request a tool" covers the rest.
 */
type Logo = { Icon: IconType; colour: string };

// Connectable tools sit in the middle, where the fade is lightest.
export const HEADER_LOGOS: [Logo[], Logo[]] = [
    [
        { Icon: SiAirtable, colour: "#f5a700" },
        { Icon: SiXero, colour: "#13b5ea" },
        { Icon: SiTrello, colour: "#0052cc" },
        { Icon: SiMailchimp, colour: "#241c15" },
        { Icon: SiNotion, colour: "#000000" },
        { Icon: SiGithub, colour: "#181717" },
        { Icon: SiSalesforce, colour: "#00a1e0" },
        { Icon: SiStripe, colour: "#635bff" },
        { Icon: SiHubspot, colour: "#ff7a59" },
        { Icon: SiPaypal, colour: "#003087" },
        { Icon: SiGoogle, colour: "#4285f4" },
        { Icon: SiZendesk, colour: "#03363d" },
        { Icon: SiDiscord, colour: "#5865f2" },
        { Icon: SiShopify, colour: "#7ab55c" },
        { Icon: SiTypeform, colour: "#262627" },
        { Icon: SiPaddle, colour: "#c79400" },
    ],
    [
        { Icon: SiCalendly, colour: "#006bff" },
        { Icon: SiClickup, colour: "#7b68ee" },
        { Icon: SiJira, colour: "#0052cc" },
        { Icon: SiQuickbooks, colour: "#2ca01c" },
        { Icon: SiGmail, colour: "#ea4335" },
        { Icon: SiIntercom, colour: "#286efa" },
        { Icon: SiZoom, colour: "#0b5cff" },
        { Icon: SiSlack, colour: "#4a154b" },
        { Icon: SiResend, colour: "#000000" },
        { Icon: SiGitlab, colour: "#fc6d26" },
        { Icon: SiZapier, colour: "#ff4f00" },
        { Icon: SiMixpanel, colour: "#7856ff" },
        { Icon: SiAsana, colour: "#f06a6a" },
        { Icon: SiLinear, colour: "#5e6ad2" },
        { Icon: SiGoogleanalytics, colour: "#e37400" },
        { Icon: SiGooglesheets, colour: "#34a853" },
    ],
];
