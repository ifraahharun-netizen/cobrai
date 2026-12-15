import { SiClaude, SiHubspot, SiPosthog, SiResend, SiSlack, SiStripe, SiZendesk } from "react-icons/si";
import AuthButton from "@/components/landing/AuthButton";
import { BehaviourVisual, ForecastVisual } from "@/components/landing/ClaudeSections";
import HowItWorks from "@/components/landing/HowItWorks";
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
                            From first sync to saved <em>revenue</em>
                        </h2>
                        <p className={styles.sectionLead}>
                            Four steps, one place. Connect your data, see who is at
                            risk, ask Claude why, and act before they leave.
                        </p>
                    </div>
                    <HowItWorks />
                </div>
            </section>
        </div>
    );
}
