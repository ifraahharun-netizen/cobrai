import { ArrowUp, Check } from "lucide-react";
import { SiClaude, SiHubspot, SiStripe, SiZendesk } from "react-icons/si";
import { CobraiMark } from "@/components/brand/CobraiLogo";
import styles from "./howItWorks.module.css";

/**
 * How it works and what's in the product, as one bento grid: each step shows
 * the part of Cobrai that does it. Figures match the other landing visuals.
 */
export default function HowItWorks() {
    return (
        <div className={styles.grid}>
            <article className={`${styles.card} ${styles.narrow}`}>
                <div className={styles.visual}>
                    <ConnectVisual />
                </div>
                <Copy
                    step="01"
                    tag="Integrations"
                    title="Connect your data"
                    body="Link Stripe and HubSpot in a few minutes. Read-only, no engineering work."
                />
            </article>

            <article className={`${styles.card} ${styles.wide}`}>
                <div className={styles.visual}>
                    <RiskVisual />
                </div>
                <Copy
                    step="02"
                    tag="Metrics"
                    title="See who is at risk"
                    body="Every account scored for churn risk, with the revenue it puts on the line."
                />
            </article>

            <article className={`${styles.card} ${styles.wide}`}>
                <div className={styles.visual}>
                    <AskVisual />
                </div>
                <Copy
                    step="03"
                    tag="Ask Claude"
                    title="Understand why"
                    body="Ask why churn moved or who needs you this week, and get an answer in plain English."
                />
            </article>

            <article className={`${styles.card} ${styles.narrow}`}>
                <div className={styles.visual}>
                    <InboxVisual />
                </div>
                <Copy
                    step="04"
                    tag="Inbox"
                    title="Act before they leave"
                    body="Send the email Claude drafts from your own domain, and see when it's opened."
                />
            </article>
        </div>
    );
}

function Copy({ step, tag, title, body }: { step: string; tag: string; title: string; body: string }) {
    return (
        <div className={styles.copy}>
            <div className={styles.meta}>
                <span className={styles.step}>{step}</span>
                <span className={styles.tag}>{tag}</span>
            </div>
            <h3>{title}</h3>
            <p>{body}</p>
        </div>
    );
}

function ConnectVisual() {
    const sources = [
        { name: "Stripe", Icon: SiStripe, colour: "#635bff" },
        { name: "HubSpot", Icon: SiHubspot, colour: "#ff7a59" },
        { name: "Zendesk", Icon: SiZendesk, colour: "#03363d" },
    ];
    return (
        <div className={styles.connect} aria-hidden="true">
            <ul className={styles.sources}>
                {sources.map(({ name, Icon, colour }) => (
                    <li key={name}>
                        <Icon size={14} style={{ color: colour }} />
                        {name}
                        <span className={styles.syncDot} />
                    </li>
                ))}
            </ul>
            <div className={styles.lines} />
            <div className={styles.hub}>
                <CobraiMark size={22} />
            </div>
        </div>
    );
}

function RiskVisual() {
    const rows = [
        { name: "CedarWorks", reason: "Card failing", risk: 91, mrr: "£21.9k" },
        { name: "Kite Labs", reason: "Usage down 58%", risk: 87, mrr: "£12.9k" },
        { name: "NovaPay", reason: "Renewal stalled", risk: 76, mrr: "£8.4k" },
    ];
    return (
        <div className={styles.panel} aria-hidden="true">
            <div className={styles.panelHead}>
                <span>Accounts at risk</span>
                <span className={styles.panelTotal}>£43.2k MRR</span>
            </div>
            {rows.map((row) => (
                <div className={styles.riskRow} key={row.name}>
                    <span className={styles.avatar}>{row.name[0]}</span>
                    <span className={styles.riskName}>
                        {row.name}
                        <small>{row.reason}</small>
                    </span>
                    <span className={styles.riskBar}>
                        <span style={{ width: `${row.risk}%` }} />
                    </span>
                    <span className={styles.riskScore}>{row.risk}</span>
                    <span className={styles.riskMrr}>{row.mrr}</span>
                </div>
            ))}
        </div>
    );
}

function AskVisual() {
    return (
        <div className={styles.chat} aria-hidden="true">
            <div className={styles.userMsg}>Why did churn risk rise this month?</div>
            <div className={styles.claudeMsg}>
                <span className={styles.claudeIcon}>
                    <SiClaude size={12} />
                </span>
                <p>
                    <strong>Two accounts drive most of it.</strong> CedarWorks&rsquo; card is failing,
                    and Kite Labs&rsquo; usage fell 58% after their admin left. Reaching both this week
                    protects £34.8k MRR.
                </p>
            </div>
            <div className={styles.askBox}>
                <span>Ask about your customers…</span>
                <span className={styles.askSend}>
                    <ArrowUp size={12} />
                </span>
            </div>
        </div>
    );
}

function InboxVisual() {
    return (
        <div className={styles.mail} aria-hidden="true">
            <div className={styles.mailRow}>
                <span className={styles.mailLabel}>To</span>
                priya@kitelabs.io
            </div>
            <div className={styles.mailRow}>
                <span className={styles.mailLabel}>Subject</span>
                A quick walkthrough before renewal
            </div>
            <div className={styles.mailBody}>
                <span />
                <span />
                <span className={styles.short} />
            </div>
            <div className={styles.mailFoot}>
                <span className={styles.opened}>
                    <Check size={11} strokeWidth={2.5} />
                    Opened
                </span>
                <span className={styles.sendBtn}>Send</span>
            </div>
        </div>
    );
}
