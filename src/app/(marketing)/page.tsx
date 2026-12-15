import { BarChart3, Inbox, Link2, MessageSquareText, Send, Sparkles } from "lucide-react";
import { SiClaude, SiHubspot, SiPosthog, SiResend, SiSlack, SiStripe, SiZendesk } from "react-icons/si";
import AuthButton from "@/components/landing/AuthButton";
import { BehaviourVisual, ForecastVisual } from "@/components/landing/ClaudeSections";
import OverviewPreview from "@/components/landing/OverviewPreview";
import styles from "./landing.module.css";

const tools = [
    { name: "Stripe", Icon: SiStripe },
    { name: "HubSpot", Icon: SiHubspot },
    { name: "Claude", Icon: SiClaude },
    { name: "Zendesk", Icon: SiZendesk },
    { name: "PostHog", Icon: SiPosthog },
    { name: "Slack", Icon: SiSlack },
    { name: "Resend", Icon: SiResend },
];

const steps = [
    {
        title: "Connect",
        body: "Link Stripe and HubSpot in a few minutes. Read-only, no engineering work.",
        Icon: Link2,
    },
    {
        title: "Understand",
        body: "Claude reads each account's behaviour, explains what changed and predicts who will churn.",
        Icon: Sparkles,
    },
    {
        title: "Act",
        body: "Send the retention email Claude drafts, from your own domain, and track the reply.",
        Icon: Send,
    },
];

const features = [
    {
        title: "Metrics",
        body: "Overview, retention and accounts, built from your billing and CRM data.",
        Icon: BarChart3,
    },
    {
        title: "Ask Claude",
        body: "Ask why churn moved or who is at risk, in plain English.",
        Icon: MessageSquareText,
    },
    {
        title: "Inbox",
        body: "Two-way retention email from your own domain, next to each account.",
        Icon: Inbox,
    },
];

export default function HomePage() {
    return (
        <div className={styles.page}>
            <section className={styles.hero}>
                <div className={styles.shell}>
                    <div className={styles.heroCopy}>
                        <span className={styles.pill}>
                            <span className={styles.pillDot} aria-hidden="true" />
                            Retention intelligence, powered by Claude
                        </span>
                        <h1 className={styles.heroTitle}>
                            Stop churn before <em>revenue</em> drops
                        </h1>
                        <p className={styles.heroLead}>
                            Identify risk, understand why, and act before customers
                            leave. Claude reads your Stripe and HubSpot data and
                            forecasts your MRR.
                        </p>
                        <div className={styles.heroActions}>
                            <AuthButton view="signup" className={styles.btnPrimary}>
                                Start free trial
                            </AuthButton>
                            <a href="#how-it-works" className={styles.btnSecondary}>
                                See how it works
                            </a>
                        </div>
                        <p className={styles.heroNote}>14-day free Pro trial · No card needed</p>
                    </div>

                    <div className={styles.previewWrap}>
                        <div className={styles.previewGlow} aria-hidden="true" />
                        <OverviewPreview />
                    </div>
                </div>
            </section>

            <section className={styles.tools} aria-label="Works with">
                <div className={styles.shell}>
                    <p className={styles.toolsLabel}>Works with the tools you already use</p>
                    <ul className={styles.toolsRow}>
                        {tools.map(({ name, Icon }) => (
                            <li key={name}>
                                <Icon size={18} aria-hidden="true" />
                                {name}
                            </li>
                        ))}
                    </ul>
                </div>
            </section>

            <section className={styles.section} id="claude">
                <div className={styles.shell}>
                    <div className={styles.sectionHead}>
                        <span className={styles.eyebrow}>Interpretation</span>
                        <h2>
                            Claude explains what your <em>customers</em> are doing
                        </h2>
                        <p className={styles.sectionLead}>
                            Not just that usage dropped, but why, and what it means
                            for revenue.
                        </p>
                    </div>
                    <BehaviourVisual />
                </div>
            </section>

            <section className={styles.section} id="forecast">
                <div className={styles.shell}>
                    <div className={styles.sectionHead}>
                        <span className={styles.eyebrow}>Forecasting</span>
                        <h2>
                            See where <em>MRR</em> is heading
                        </h2>
                        <p className={styles.sectionLead}>
                            A forecast built from each account&rsquo;s risk, with
                            Claude naming the customers that move it.
                        </p>
                    </div>
                    <ForecastVisual />
                </div>
            </section>

            <section className={styles.section} id="how-it-works">
                <div className={styles.shell}>
                    <div className={styles.sectionHead}>
                        <span className={styles.eyebrow}>How it works</span>
                        <h2>
                            Connect, understand, <em>act</em>
                        </h2>
                    </div>
                    <ol className={styles.cards}>
                        {steps.map(({ title, body, Icon }, index) => (
                            <li className={styles.card} key={title}>
                                <div className={styles.cardTop}>
                                    <span className={styles.cardIcon}>
                                        <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
                                    </span>
                                    <span className={styles.cardNum}>0{index + 1}</span>
                                </div>
                                <h3>{title}</h3>
                                <p>{body}</p>
                            </li>
                        ))}
                    </ol>
                </div>
            </section>

            <section className={styles.section} id="features">
                <div className={styles.shell}>
                    <div className={styles.sectionHead}>
                        <span className={styles.eyebrow}>In the product</span>
                        <h2>
                            Everything in <em>one</em> place
                        </h2>
                    </div>
                    <div className={styles.cards}>
                        {features.map(({ title, body, Icon }) => (
                            <div className={styles.card} key={title}>
                                <div className={styles.cardTop}>
                                    <span className={styles.cardIcon}>
                                        <Icon size={18} strokeWidth={1.8} aria-hidden="true" />
                                    </span>
                                </div>
                                <h3>{title}</h3>
                                <p>{body}</p>
                            </div>
                        ))}
                    </div>
                </div>
            </section>
        </div>
    );
}
