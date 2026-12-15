"use client";

import { useEffect, useMemo, useState } from "react";
import { PRO_PLAN_HIGHLIGHTS, STARTER_PLAN_HIGHLIGHTS } from "@/lib/billing/planFeatures";
import type { User } from "firebase/auth";
import { AlertTriangle, ArrowRight, Check, ChevronRight, CreditCard, Lock, PlugZap, PoundSterling, ShieldAlert, X } from "lucide-react";
import ClaudeMark from "../analytics/ClaudeMark";
import KpiTile from "../analytics/KpiTile";
import InfoTip from "../analytics/InfoTip";
import metricStyles from "../analytics/metrics.module.css";
import analyticsStyles from "../analytics/analytics.module.css";
import dynamic from "next/dynamic";
import type { EChartsOption } from "echarts";

import { firstTimeThisSession, trackConversionEvent } from "@/lib/billing/trackClient";

import styles from "./TrialUpgradeGate.module.css";

type TrialImpact = {
    accountsMonitored: number;
    highRiskAccounts: number;
    aiActionsGenerated: number;
    customersRetained: number;
    revenueProtectedMinor: number;
    paymentsRecovered: number;
};

type TrialAtStake = {
    mrrTrackedMinor: number;
    atRiskMinor: number;
    atRiskAccounts: number;
    failedPaymentsMinor: number;
    failedPayments: number;
    topAccounts: Array<{ name: string; reason: string; riskScore: number; mrrMinor: number; nextStep?: string }>;
};

type MrrPoint = { month: string; mrrMinor: number };

export type TrialStatus = {
    workspaceId: string;
    tier: string;
    trialStartedAt: string | null;
    trialEndsAt: string | null;
    trialExpired: boolean;
    trialActive: boolean;
    hasActiveSubscription: boolean;
    daysRemaining: number;
    accessExempt?: boolean;
    impact: TrialImpact;
    atStake?: TrialAtStake;
    mrrTrend?: MrrPoint[];
    currency?: string;
    summary: string;
};

type Props = {
    user: User;
    status: TrialStatus;
    /** "locked": the dashboard's page once the trial has ended (default). "reminder": a closable window opened from the banner before it ends. */
    mode?: "locked" | "reminder";
    onClose?: () => void;
};

const SUPPORT_EMAIL = "cobrai@cobrai.uk";

type PaidTier = "starter" | "pro";

const PLANS: Record<PaidTier, { name: string; priceMinor: number; tagline: string; features: string[] }> = {
    starter: {
        name: "Starter",
        priceMinor: 9900,
        tagline: "See churn risk early and act on it yourself.",
        features: STARTER_PLAN_HIGHLIGHTS,
    },
    pro: {
        name: "Pro",
        priceMinor: 29900,
        tagline: "Recover failed payments and forecast what's next.",
        features: PRO_PLAN_HIGHLIGHTS,
    },
};

const EMPTY_AT_STAKE: TrialAtStake = {
    mrrTrackedMinor: 0,
    atRiskMinor: 0,
    atRiskAccounts: 0,
    failedPaymentsMinor: 0,
    failedPayments: 0,
    topAccounts: [],
};

function money(minor: number, currency: string) {
    return new Intl.NumberFormat("en-GB", {
        style: "currency",
        currency,
        maximumFractionDigits: 0,
    }).format(Math.max(0, minor) / 100);
}

function plural(n: number, one: string, many = `${one}s`) {
    return `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Time left until `target`, ticking once a minute. Null once it has passed. */
function useCountdown(target: number | null) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (target === null) return;
        const id = window.setInterval(() => setNow(Date.now()), 60_000);
        return () => window.clearInterval(id);
    }, [target]);
    if (target === null || target <= now) return null;
    const left = target - now;
    return {
        days: Math.floor(left / DAY_MS),
        hours: Math.floor((left % DAY_MS) / 3_600_000),
        minutes: Math.floor((left % 3_600_000) / 60_000),
    };
}

function formatDate(iso: string | null) {
    if (!iso) return null;
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
        ? null
        : d.toLocaleDateString("en-GB", { day: "numeric", month: "long" });
}

export default function TrialUpgradeGate({ user, status, mode = "locked", onClose }: Props) {
    const [checkoutLoading, setCheckoutLoading] = useState<PaidTier | null>(null);
    const [checkoutError, setCheckoutError] = useState("");
    const [connecting, setConnecting] = useState(false);
    const isReminder = mode === "reminder";
    const visible = isReminder ? !status.hasActiveSubscription : status.trialExpired && !status.hasActiveSubscription;

    const currency = status.currency || "GBP";
    const stake = status.atStake ?? EMPTY_AT_STAKE;
    const impact = status.impact;

    // Monthly revenue Cobrai can help keep: at-risk accounts plus unpaid failed invoices.
    const recoverableMinor = stake.atRiskMinor + stake.failedPaymentsMinor;
    const hasData = stake.mrrTrackedMinor > 0 || recoverableMinor > 0 || impact.accountsMonitored > 0;

    // Average monthly value of an at-risk account, used for "pays for itself" maths.
    const avgAccountMinor = stake.atRiskAccounts > 0 ? stake.atRiskMinor / stake.atRiskAccounts : 0;
    /** Plain-English payback for a plan, from this customer's own numbers. Pro also counts failed payments it helps recover. */
    function paybackLine(tier: PaidTier): string | null {
        const price = PLANS[tier].priceMinor;
        const failed = tier === "pro" ? stake.failedPaymentsMinor : 0;
        if (failed >= price) {
            return `Recovering your ${money(failed, currency)} of failed payments covers it on its own.`;
        }
        if (avgAccountMinor <= 0) return null;
        const n = Math.ceil((price - failed) / avgAccountMinor);
        if (n > stake.atRiskAccounts) return null;
        const accounts = `${n} of your ${stake.atRiskAccounts} at-risk accounts`;
        return failed > 0
            ? `Recovering your ${money(failed, currency)} of failed payments and keeping ${accounts} covers it.`
            : `Pays for itself if it keeps ${accounts}.`;
    }
    const savedSoFar = [
        impact.revenueProtectedMinor > 0 ? `${money(impact.revenueProtectedMinor, currency)} of revenue protected` : null,
        impact.paymentsRecovered > 0 ? plural(impact.paymentsRecovered, "failed payment") + " recovered" : null,
        impact.customersRetained > 0 ? plural(impact.customersRetained, "customer") + " kept" : null,
    ].filter(Boolean) as string[];

    // Pro when there's failed payments to recover or more at risk than Pro costs.
    const recommended: PaidTier =
        stake.failedPayments > 0 || recoverableMinor >= PLANS.pro.priceMinor ? "pro" : "starter";

    const recommendation = useMemo(() => {
        if (!hasData || recoverableMinor <= 0) {
            return recommended === "pro"
                ? "Pro adds card update links for failed payments, and forecasting."
                : "Starter covers the essentials while you grow.";
        }
        const plan = PLANS[recommended];
        const multiple = recoverableMinor / plan.priceMinor;
        const atStake =
            multiple >= 1
                ? `${money(recoverableMinor, currency)} a month is at stake, about ${multiple >= 10 ? Math.round(multiple) : multiple.toFixed(1)}× what ${plan.name} costs`
                : `${money(recoverableMinor, currency)} a month is at stake`;
        return stake.failedPayments > 0 && recommended === "pro"
            ? `Pro is recommended: it helps you recover your ${plural(stake.failedPayments, "failed payment")}, and ${atStake}.`
            : `${plan.name} is recommended: ${atStake}.`;
    }, [hasData, recoverableMinor, recommended, stake.failedPayments, currency]);

    useEffect(() => {
        if (!visible || !isReminder) return;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => {
            document.body.style.overflow = previousOverflow;
        };
    }, [visible, isReminder]);

    // Funnel: one view per tab session for the lock screen; every open for the reminder.
    useEffect(() => {
        if (!visible) return;
        if (isReminder) trackConversionEvent(user, "reminder_viewed");
        else if (firstTimeThisSession(`cobrai:report_viewed:${status.workspaceId}`)) {
            trackConversionEvent(user, "report_viewed", { hasData });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [visible, isReminder]);

    useEffect(() => {
        if (!visible || !isReminder || !onClose) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [visible, isReminder, onClose]);

    async function connectStripe() {
        if (connecting) return;
        setConnecting(true);
        setCheckoutError("");
        trackConversionEvent(user, "connect_stripe_clicked", { from: mode });
        try {
            const token = await user.getIdToken();
            const response = await fetch("/api/integrations/stripe/connect", {
                headers: { Authorization: `Bearer ${token}` },
                cache: "no-store",
            });
            const data = (await response.json().catch(() => null)) as { url?: string; error?: string } | null;
            if (!response.ok || !data?.url) throw new Error(data?.error || "Couldn't start the Stripe connection.");
            window.location.assign(data.url);
        } catch (error) {
            setCheckoutError(error instanceof Error ? error.message : "Couldn't start the Stripe connection.");
            setConnecting(false);
        }
    }

    async function continueWithPlan(tier: PaidTier) {
        if (checkoutLoading) return;
        setCheckoutLoading(tier);
        setCheckoutError("");
        trackConversionEvent(user, "plan_clicked", { tier, from: mode, recommended: tier === recommended });

        try {
            const token = await user.getIdToken();
            const response = await fetch("/api/stripe/checkout", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ workspaceId: status.workspaceId, tier }),
            });
            const data = (await response.json().catch(() => null)) as { url?: string; error?: string } | null;
            if (!response.ok || !data?.url) {
                throw new Error(data?.error || "Unable to open secure checkout.");
            }
            window.location.assign(data.url);
        } catch (error) {
            setCheckoutError(error instanceof Error ? error.message : "Unable to open secure checkout.");
            setCheckoutLoading(null);
        }
    }

    // Before the trial ends (reminder window), count down to the end.
    const trialEndMs = status.trialEndsAt ? new Date(status.trialEndsAt).getTime() : null;
    const countdown = useCountdown(isReminder && trialEndMs !== null && !Number.isNaN(trialEndMs) ? trialEndMs : null);

    if (!visible) {
        return null;
    }

    const endedOn = formatDate(status.trialEndsAt);
    const busy = checkoutLoading !== null;
    const trend = (status.mrrTrend ?? []).filter((p) => p.mrrMinor > 0).length > 0 ? status.mrrTrend ?? [] : [];
    const supportHref = (subject: string) => `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}`;
    const scrollToPlans = () => document.getElementById("trial-plans")?.scrollIntoView({ behavior: "smooth", block: "start" });

    const deadlineText =
        isReminder && countdown
            ? `Your trial ends in ${countdown.days > 0 ? plural(countdown.days, "day") : plural(countdown.hours, "hour")}${endedOn ? `, on ${endedOn}` : ""}`
            : null;

    const insights = buildInsights({ trend, stake, currency, wins: savedSoFar });

    const report = (
        <div className={styles.report}>
            {/* 1. Header card */}
            <section className={styles.hero}>
                {isReminder && onClose ? (
                    <button type="button" className={styles.close} onClick={onClose} aria-label="Close">
                        <X size={16} strokeWidth={2} aria-hidden="true" />
                    </button>
                ) : null}
                <span className={styles.badge}>
                    <Lock size={12} strokeWidth={2} aria-hidden="true" />
                    {isReminder
                        ? status.daysRemaining > 0 ? `Trial ends in ${plural(status.daysRemaining, "day")}` : "Trial ends today"
                        : endedOn ? `Trial ended ${endedOn}` : "Trial ended"}
                </span>
                <h1 id="trial-report-title" className={styles.title}>
                    {isReminder ? "Your trial ends soon" : "Your trial has ended"}
                </h1>
                <p id="trial-report-subtitle" className={styles.subtitle}>
                    {hasData
                        ? "Here's what Cobrai found in your business. Choose a plan to keep acting on it. Your data and history are kept."
                        : "Choose a plan to keep using Cobrai. Your workspace and settings are kept."}
                </p>
                <div className={styles.heroActions}>
                    <button type="button" className={styles.primary} onClick={scrollToPlans}>
                        Choose a plan
                    </button>
                    <a
                        className={styles.secondary}
                        href={supportHref("Question about Cobrai plans")}
                        onClick={() => trackConversionEvent(user, "talk_to_us_clicked", { from: mode })}
                    >
                        Talk to us
                    </a>
                </div>
                {deadlineText ? (
                    <p className={styles.deadline}>
                        <span className={styles.dot} aria-hidden="true" />
                        {deadlineText}
                    </p>
                ) : null}
            </section>

            {hasData ? (
                <>
                    {/* 2. Value cards */}
                    <div className={styles.sectionHead}>
                        <h2>Your trial report</h2>
                        <span>{status.trialStartedAt && endedOn ? `${formatDate(status.trialStartedAt)} – ${endedOn}` : "Last 14 days"}</span>
                    </div>
                    {/* Same KPI strip as the Metrics page */}
                    <div className={`${metricStyles.kpiTiles} ${styles.kpis}`}>
                        <KpiTile
                            label="Recurring revenue"
                            icon={<PoundSterling size={14} strokeWidth={1.8} aria-hidden="true" />}
                            info="Total revenue from all active subscriptions this month."
                            value={money(stake.mrrTrackedMinor, currency)}
                            change={null}
                            changeLabel="a month, from your billing"
                            better="up"
                        />
                        <KpiTile
                            label="Revenue at risk"
                            icon={<AlertTriangle size={14} strokeWidth={1.8} aria-hidden="true" />}
                            info="Monthly revenue from customers showing signs of leaving."
                            value={money(stake.atRiskMinor, currency)}
                            change={null}
                            changeLabel={`a month · ${plural(stake.atRiskAccounts, "account")}`}
                            better="down"
                        />
                        <KpiTile
                            label="Failed payments"
                            icon={<CreditCard size={14} strokeWidth={1.8} aria-hidden="true" />}
                            info="Invoices that failed and haven't been paid yet."
                            value={money(stake.failedPaymentsMinor, currency)}
                            change={null}
                            changeLabel={plural(stake.failedPayments, "unpaid invoice")}
                            better="down"
                        />
                        <KpiTile
                            label="Risks flagged"
                            icon={<ShieldAlert size={14} strokeWidth={1.8} aria-hidden="true" />}
                            info="High-risk accounts Cobrai flagged during your trial."
                            value={impact.highRiskAccounts.toLocaleString("en-GB")}
                            change={null}
                            changeLabel={`across ${plural(impact.accountsMonitored, "account")}`}
                            better="down"
                        />
                    </div>

                    {/* Chart (Metrics page card) with Claude's insights beside it */}
                    <section className={styles.chartSplit}>
                    <div className={`${analyticsStyles.revenueOverviewCard} ${metricStyles.gridCard}`}>
                        <div className={analyticsStyles.revenueOverviewHeader}>
                            <div>
                                <h3>
                                    Monthly recurring revenue
                                    <InfoTip
                                        label="Monthly recurring revenue"
                                        text="Your recurring revenue month by month, and how much of it is healthy, at risk or stuck in failed payments."
                                    />
                                </h3>
                            </div>
                        </div>
                        {trend.length > 0 ? (
                            <>
                                <div className={analyticsStyles.revenueOverviewValueRow}>
                                    <strong>{money(trend[trend.length - 1].mrrMinor, currency)}</strong>
                                    {(() => {
                                        const diff = trend[trend.length - 1].mrrMinor - trend[0].mrrMinor;
                                        return (
                                            <span className={metricStyles.headDelta}>
                                                <b className={diff >= 0 ? metricStyles.deltaGood : metricStyles.deltaBad}>
                                                    {diff >= 0 ? "+" : "−"}{money(Math.abs(diff), currency)}
                                                </b>
                                                <span>· last 6 months</span>
                                            </span>
                                        );
                                    })()}
                                </div>
                                <div className={analyticsStyles.revenueOverviewChart}>
                                    <MrrChart points={trend} currency={currency} markers={insights.filter((n) => n.at !== undefined)} />
                                </div>
                            </>
                        ) : (
                            <p className={styles.empty}>Connect Stripe to see your revenue over time.</p>
                        )}
                        <RevenueHealth
                            trackedMinor={stake.mrrTrackedMinor}
                            atRiskMinor={stake.atRiskMinor}
                            failedMinor={stake.failedPaymentsMinor}
                            currency={currency}
                        />
                    </div>


                    <aside className={styles.insights} aria-labelledby="trial-insights-title">
                        <header className={styles.insightsHead}>
                            <span className={styles.claudeBadge} aria-hidden="true"><ClaudeMark size={15} /></span>
                            <div>
                                <h3 id="trial-insights-title">Claude insights</h3>
                                <p>What Claude found during your trial</p>
                            </div>
                        </header>
                        {status.summary ? <p className={styles.insightSummary}>{status.summary}</p> : null}
                        <ol className={styles.insightList}>
                            {insights.map((note) => (
                                <li key={note.n}>
                                    <b className={styles[`tone_${note.tone}`]}>{note.n}</b>
                                    <span>
                                        <strong>{note.title}</strong>
                                        {note.detail}
                                    </span>
                                </li>
                            ))}
                        </ol>
                        <button type="button" className={styles.askClaude} onClick={scrollToPlans}>
                            <ClaudeMark size={13} />
                            <span>Ask Claude about your customers</span>
                            <Lock size={12} strokeWidth={2} aria-hidden="true" />
                        </button>
                    </aside>
                    </section>

                    {/* 4. Customers about to leave */}
                    {stake.topAccounts.length > 0 ? (
                        <section className={styles.card} aria-labelledby="trial-accounts-title">
                            <header className={styles.cardHead}>
                                <div>
                                    <h3 id="trial-accounts-title">Customers about to leave</h3>
                                    <p>Biggest first. Cobrai has a next step ready for each one.</p>
                                </div>
                                <span className={styles.accentText}>{money(stake.atRiskMinor, currency)}/mo at risk</span>
                            </header>
                            <div className={styles.table} role="table" aria-label="Customers about to leave">
                                <div className={styles.row} role="row" data-head>
                                    <span role="columnheader">Customer</span>
                                    <span role="columnheader">Risk</span>
                                    <span role="columnheader">Next step</span>
                                    <span role="columnheader">MRR</span>
                                </div>
                                {stake.topAccounts.map((account) => (
                                    <div key={account.name} className={styles.row} role="row">
                                        <span role="cell" className={styles.customer}>
                                            <span className={styles.avatar} aria-hidden="true">{initials(account.name)}</span>
                                            <span className={styles.customerText}>
                                                <strong>{account.name}</strong>
                                                <small>{account.reason}</small>
                                            </span>
                                        </span>
                                        <span role="cell" className={styles.risk} data-level={riskLevel(account.riskScore)}>
                                            <span className={styles.riskTrack} aria-hidden="true">
                                                <span style={{ width: `${Math.min(100, account.riskScore)}%` }} />
                                            </span>
                                            <b className={styles.riskPill}>{account.riskScore}</b>
                                        </span>
                                        <span role="cell" className={styles.next}>
                                            <Lock size={12} strokeWidth={2} aria-hidden="true" />
                                            <span className={styles.blurred} aria-hidden="true">{account.nextStep ?? "Book a personal check-in"}</span>
                                            <span className={styles.srOnly}>Hidden until you choose a plan</span>
                                        </span>
                                        <span role="cell" className={styles.mrrCell}>{money(account.mrrMinor, currency)}</span>
                                    </div>
                                ))}
                            </div>
                            {stake.atRiskAccounts > stake.topAccounts.length ? (
                                <p className={styles.more}>+ {plural(stake.atRiskAccounts - stake.topAccounts.length, "more account")} at risk</p>
                            ) : null}
                        </section>
                    ) : null}
                </>
            ) : (
                <section className={`${styles.card} ${styles.connect}`}>
                    <PlugZap size={18} strokeWidth={1.8} aria-hidden="true" />
                    <div>
                        <h3>See what&apos;s at stake in your business</h3>
                        <p>Connect Stripe and Cobrai builds your report before you choose a plan.</p>
                    </div>
                    <button type="button" className={styles.secondary} onClick={connectStripe} disabled={connecting}>
                        {connecting ? "Connecting…" : "Connect Stripe"}
                    </button>
                </section>
            )}

            {/* 5. Plans */}
            <section id="trial-plans" className={styles.plansSection} aria-labelledby="trial-plans-title">
                <div className={styles.sectionHead}>
                    <h2 id="trial-plans-title">Choose a plan</h2>
                    <span>Monthly · Cancel anytime</span>
                </div>
                <p className={styles.recommendation}>{recommendation}</p>
                <div className={styles.plans}>
                    {(["starter", "pro"] as PaidTier[]).map((tier) => {
                        const option = PLANS[tier];
                        const isRecommended = tier === recommended;
                        const payback = paybackLine(tier);
                        return (
                            <article key={tier} className={`${styles.plan} ${isRecommended ? styles.planRecommended : ""}`}>
                                <div className={styles.planTop}>
                                    <h3>{option.name}</h3>
                                    {isRecommended ? <span className={styles.tag}>Recommended</span> : null}
                                </div>
                                <p className={styles.price}>{money(option.priceMinor, currency)}<span>/month</span></p>
                                <p className={styles.tagline}>{option.tagline}</p>
                                {payback ? <p className={styles.payback}>{payback}</p> : null}
                                <ul>
                                    {option.features.map((feature) => (
                                        <li key={feature}><Check size={14} strokeWidth={2.2} aria-hidden="true" />{feature}</li>
                                    ))}
                                </ul>
                                <button
                                    type="button"
                                    className={isRecommended ? styles.primary : styles.secondary}
                                    onClick={() => continueWithPlan(tier)}
                                    disabled={busy}
                                >
                                    {checkoutLoading === tier ? "Opening secure checkout…" : `Continue with ${option.name}`}
                                    {checkoutLoading === tier ? null : <ArrowRight size={14} strokeWidth={2} aria-hidden="true" />}
                                </button>
                            </article>
                        );
                    })}
                </div>
                {checkoutError ? <div className={styles.error} role="alert">{checkoutError}</div> : null}
            </section>

            {/* 6. Small cards */}
            <section className={styles.tiles}>
                <a className={styles.tile} href={supportHref("Help choosing a Cobrai plan")}>
                    <h3>Not sure which plan?</h3>
                    <p>Tell us about your business and we&apos;ll help you pick.</p>
                    <span>Talk to us <ChevronRight size={14} strokeWidth={2} aria-hidden="true" /></span>
                </a>
                <div className={styles.tile}>
                    <h3>Your data is kept</h3>
                    <p>Accounts, history and settings from your trial are all still here.</p>
                    <span className={styles.tileMuted}>Unlocks the moment you pay</span>
                </div>
                <a className={styles.tile} href="/dashboard/settings#plan">
                    <h3>Billing and account</h3>
                    <p>See your plan, update your details or get in touch.</p>
                    <span>Open settings <ChevronRight size={14} strokeWidth={2} aria-hidden="true" /></span>
                </a>
            </section>
        </div>
    );

    if (!isReminder) return report;

    return (
        <div
            className={styles.overlay}
            role="dialog"
            aria-modal="true"
            aria-labelledby="trial-report-title"
            aria-describedby="trial-report-subtitle"
        >
            {report}
        </div>
    );
}

type Insight = { n: number; tone: "good" | "warn" | "bad"; title: string; detail: string; at?: number };

/** Numbered findings for the Claude insights panel; `at` is the chart point (month index) a note marks. */
function buildInsights({ trend, stake, currency, wins }: { trend: MrrPoint[]; stake: TrialAtStake; currency: string; wins: string[] }): Insight[] {
    const notes: Omit<Insight, "n">[] = [];
    if (trend.length >= 2) {
        const first = trend[0].mrrMinor;
        const last = trend[trend.length - 1].mrrMinor;
        const diff = last - first;
        const steps = trend.slice(1).map((p, i) => ({ i: i + 1, change: p.mrrMinor - trend[i].mrrMinor }));
        const slowest = steps.reduce((a, b) => (b.change < a.change ? b : a));
        const month = new Date(`${trend[slowest.i].month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", timeZone: "UTC" });
        notes.push({
            tone: diff >= 0 ? "good" : "bad",
            title: diff >= 0 ? `Up ${money(diff, currency)} in 6 months` : `Down ${money(-diff, currency)} in 6 months`,
            detail: slowest.change < 0
                ? `Revenue fell by ${money(-slowest.change, currency)} in ${month}, the weakest month.`
                : `${month} was the slowest month, adding ${money(slowest.change, currency)}.`,
            at: slowest.i,
        });
    }
    if (stake.atRiskMinor > 0) {
        const share = stake.mrrTrackedMinor > 0 ? Math.round((stake.atRiskMinor / stake.mrrTrackedMinor) * 100) : null;
        const top = stake.topAccounts[0];
        notes.push({
            tone: "warn",
            title: `${share !== null ? `${share}% of revenue` : money(stake.atRiskMinor, currency)} at risk`,
            detail: top
                ? `${plural(stake.atRiskAccounts, "account")} may leave. ${top.name} is the biggest (${money(top.mrrMinor, currency)}/mo): ${top.reason.toLowerCase()}.`
                : `${plural(stake.atRiskAccounts, "account")} are showing signs of leaving.`,
            // Marks the latest month, unless note 1 already marks it.
            at: trend.length && notes[0]?.at !== trend.length - 1 ? trend.length - 1 : undefined,
        });
    }
    if (stake.failedPaymentsMinor > 0) {
        notes.push({
            tone: "bad",
            title: `${money(stake.failedPaymentsMinor, currency)} in failed payments`,
            detail: `${plural(stake.failedPayments, "invoice")} failed and can still be recovered.`,
        });
    }
    if (wins.length > 0) {
        notes.push({ tone: "good", title: "During your trial", detail: `${wins.join(", ")}.` });
    }
    if (notes.length === 0) {
        notes.push({ tone: "good", title: "No risks found yet", detail: "Cobrai keeps watching your customers once you choose a plan." });
    }
    return notes.map((note, i) => ({ ...note, n: i + 1 }));
}

const TONE_COLOUR: Record<Insight["tone"], string> = { good: "#16a34a", warn: "#d4a106", bad: "#dc2626" };

/** "high" (80+), "medium" (60-79) or "low": colours the risk score. */
function riskLevel(score: number) {
    return score >= 80 ? "high" : score >= 60 ? "medium" : "low";
}

function initials(name: string) {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "?";
}

const EChart = dynamic(() => import("@/components/charts/EChart"), {
    ssr: false,
    loading: () => <div style={{ height: 200 }} />,
});

/* Same chart style as the Metrics page: a thin Cobrai-blue line, faint
   horizontal grid lines, grey axis labels, a dark tooltip and a ring on
   the hovered point. EChart handles dark mode. */
const LINE_BLUE = "#3b6fe0";

function compactMoney(minor: number, currency: string) {
    const major = minor / 100;
    const symbol = currency === "GBP" ? "£" : currency === "EUR" ? "€" : currency === "USD" ? "$" : "";
    if (Math.abs(major) >= 1_000_000) return `${symbol}${(major / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
    if (Math.abs(major) >= 1_000) return `${symbol}${Math.round(major / 1_000)}k`;
    return `${symbol}${Math.round(major)}`;
}

/** Recurring revenue over the last 6 months, in the Metrics page's line style. */
function MrrChart({ points, currency, markers = [] }: { points: MrrPoint[]; currency: string; markers?: Insight[] }) {
    const option = useMemo(() => {
        const labels = points.map((p) =>
            new Date(`${p.month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" })
        );
        return {
            backgroundColor: "transparent",
            animation: false,
            grid: { top: 14, right: 8, bottom: 4, left: 0, containLabel: true },
            tooltip: {
                trigger: "axis",
                backgroundColor: "#18181b",
                borderWidth: 0,
                padding: [7, 10],
                textStyle: { color: "#ffffff", fontSize: 11.5, fontWeight: 400 },
                extraCssText: "border-radius:8px;box-shadow:0 8px 24px rgba(24,24,27,.18);",
                axisPointer: { type: "line", z: 0, lineStyle: { color: "rgba(59,111,224,0.55)", width: 1.2, type: "solid" } },
                valueFormatter: (value) => (typeof value === "number" ? money(value, currency) : "—"),
            },
            xAxis: {
                type: "category",
                boundaryGap: false,
                data: labels,
                axisLine: { show: false },
                axisTick: { show: false },
                axisLabel: { color: "#9ca3af", fontSize: 10.5, margin: 12, hideOverlap: true },
                splitLine: { show: false },
            },
            yAxis: {
                type: "value",
                scale: true,
                axisLine: { show: false },
                axisTick: { show: false },
                axisLabel: { color: "#9ca3af", fontSize: 10, margin: 10, formatter: (v: number) => compactMoney(v, currency) },
                splitLine: { show: true, lineStyle: { color: "#eef1f5", type: "solid", width: 1 } },
            },
            series: [
                {
                    name: "Recurring revenue",
                    type: "line",
                    smooth: false,
                    showSymbol: false,
                    symbol: "circle",
                    symbolSize: 11,
                    data: points.map((p) => p.mrrMinor),
                    lineStyle: { width: 1.8, color: LINE_BLUE },
                    itemStyle: { color: LINE_BLUE },
                    emphasis: {
                        disabled: false,
                        scale: false,
                        focus: "none",
                        itemStyle: { color: "#ffffff", borderColor: LINE_BLUE, borderWidth: 2.5 },
                        lineStyle: { width: 1.8 },
                    },
                    // Numbered points that match Claude's insights.
                    markPoint: {
                        symbol: "circle",
                        symbolSize: 20,
                        silent: true,
                        data: markers.map((m) => ({
                            coord: [m.at as number, points[m.at as number]?.mrrMinor ?? 0],
                            value: m.n,
                            itemStyle: { color: TONE_COLOUR[m.tone], borderColor: "#ffffff", borderWidth: 2 },
                            label: { show: true, color: "#ffffff", fontSize: 10.5, fontWeight: 600, formatter: String(m.n) },
                        })),
                    },
                },
            ],
        };
    }, [points, currency, markers]) as EChartsOption;

    return (
        <EChart option={option} />
    );
}

/** Healthy / at risk / failed payments, as the stats list under a Metrics chart. */
function RevenueHealth({ trackedMinor, atRiskMinor, failedMinor, currency }: { trackedMinor: number; atRiskMinor: number; failedMinor: number; currency: string }) {
    const total = Math.max(trackedMinor, atRiskMinor + failedMinor, 1);
    const risk = Math.min(atRiskMinor, total);
    const failed = Math.min(failedMinor, total - risk);
    const healthy = Math.max(0, total - risk - failed);
    const share = (n: number) => `${Math.round((n / total) * 100)}%`;
    const rows: Array<[label: string, tone: string, value: number]> = [
        ["Healthy", styles.healthy, healthy],
        ["At risk", styles.atRisk, risk],
        ["Failed payments", styles.failed, failed],
    ];
    return (
        <div className={`${metricStyles.statsGrid} ${styles.healthStats}`}>
            {rows.map(([label, tone, value]) => (
                <div key={label}>
                    <span><i className={`${styles.dot2} ${tone}`} aria-hidden="true" />{label}</span>
                    <strong>{money(value, currency)}</strong>
                    <small className={analyticsStyles.statComparison}><b className={styles.share}>{share(value)}</b><span>of revenue</span></small>
                </div>
            ))}
        </div>
    );
}
