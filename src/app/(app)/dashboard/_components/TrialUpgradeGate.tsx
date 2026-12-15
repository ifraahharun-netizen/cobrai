"use client";

import { useEffect, useMemo, useState } from "react";
import { PRO_PLAN_HIGHLIGHTS, STARTER_PLAN_HIGHLIGHTS } from "@/lib/billing/planFeatures";
import type { User } from "firebase/auth";
import { ArrowRight, Check, ChevronRight, Lock, PlugZap, X } from "lucide-react";
import { SiClaude } from "react-icons/si";
import { SYNC_PAUSE_AFTER_DAYS } from "@/lib/billing/access-rules";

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

    // The real deadline: nightly syncing stops a week after the trial ends.
    const trialEndMs = status.trialEndsAt ? new Date(status.trialEndsAt).getTime() : null;
    const syncStopsMs = trialEndMs === null || Number.isNaN(trialEndMs) ? null : trialEndMs + SYNC_PAUSE_AFTER_DAYS * DAY_MS;
    const countdown = useCountdown(isReminder ? trialEndMs : syncStopsMs);

    if (!visible) {
        return null;
    }

    const endedOn = formatDate(status.trialEndsAt);
    const syncStopsOn = syncStopsMs ? formatDate(new Date(syncStopsMs).toISOString()) : null;
    const busy = checkoutLoading !== null;
    const syncPaused = !isReminder && syncStopsMs !== null && countdown === null;
    const trend = (status.mrrTrend ?? []).filter((p) => p.mrrMinor > 0).length > 0 ? status.mrrTrend ?? [] : [];
    const supportHref = (subject: string) => `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}`;
    const scrollToPlans = () => document.getElementById("trial-plans")?.scrollIntoView({ behavior: "smooth", block: "start" });

    const deadlineText = isReminder
        ? countdown
            ? `Your trial ends in ${countdown.days > 0 ? plural(countdown.days, "day") : plural(countdown.hours, "hour")}${endedOn ? `, on ${endedOn}` : ""}`
            : null
        : syncPaused
            ? `Live syncing stopped${syncStopsOn ? ` on ${syncStopsOn}` : ""}. Your numbers are out of date until you choose a plan.`
            : countdown
                ? `Live syncing stops in ${countdown.days > 0 ? plural(countdown.days, "day") : plural(countdown.hours, "hour")}${syncStopsOn ? `, on ${syncStopsOn}` : ""}`
                : null;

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
                    <section className={styles.metrics} aria-label="Your numbers">
                        <article>
                            <span>Revenue at risk</span>
                            <strong className={styles.accent}>{money(stake.atRiskMinor, currency)}</strong>
                            <small>a month · {plural(stake.atRiskAccounts, "account")}</small>
                        </article>
                        <article>
                            <span>Failed payments</span>
                            <strong>{money(stake.failedPaymentsMinor, currency)}</strong>
                            <small>{plural(stake.failedPayments, "unpaid invoice")}</small>
                        </article>
                        <article>
                            <span>Recurring revenue</span>
                            <strong>{money(stake.mrrTrackedMinor, currency)}</strong>
                            <small>a month, from your billing</small>
                        </article>
                        <article>
                            <span>Risks flagged</span>
                            <strong>{impact.highRiskAccounts.toLocaleString("en-GB")}</strong>
                            <small>across {plural(impact.accountsMonitored, "account")}</small>
                        </article>
                    </section>

                    {/* 3. Chart + Claude */}
                    <section className={styles.split}>
                        <article className={styles.card}>
                            <header className={styles.cardHead}>
                                <div>
                                    <h3>Recurring revenue</h3>
                                    <p>Last 6 months, with what&apos;s at risk now</p>
                                </div>
                            </header>
                            {trend.length > 0 ? (
                                <MrrChart points={trend} atRiskMinor={recoverableMinor} currency={currency} />
                            ) : (
                                <p className={styles.empty}>Connect Stripe to see your revenue over time.</p>
                            )}
                            <RevenueHealth
                                trackedMinor={stake.mrrTrackedMinor}
                                atRiskMinor={stake.atRiskMinor}
                                failedMinor={stake.failedPaymentsMinor}
                                currency={currency}
                            />
                        </article>

                        <article className={`${styles.card} ${styles.claude}`}>
                            <header className={styles.cardHead}>
                                <div className={styles.claudeTitle}>
                                    <SiClaude size={16} color="#d97757" aria-hidden="true" />
                                    <h3>Summary by Claude</h3>
                                </div>
                            </header>
                            <p className={styles.summary}>{status.summary}</p>
                            {savedSoFar.length > 0 ? (
                                <ul className={styles.wins}>
                                    {savedSoFar.map((line) => (
                                        <li key={line}><Check size={14} strokeWidth={2.2} aria-hidden="true" />{line}</li>
                                    ))}
                                </ul>
                            ) : null}
                            <p className={styles.claudeFoot}>
                                <Lock size={12} strokeWidth={2} aria-hidden="true" />
                                Ask Claude about your customers again when you choose a plan.
                            </p>
                        </article>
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
                                            <strong>{account.name}</strong>
                                            <small>{account.reason}</small>
                                        </span>
                                        <span role="cell" className={styles.risk}>
                                            <span className={styles.riskTrack} aria-hidden="true">
                                                <span style={{ width: `${Math.min(100, account.riskScore)}%` }} />
                                            </span>
                                            {account.riskScore}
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

/** Bars for the last 6 months of MRR; the latest bar shows the part at risk. */
function MrrChart({ points, atRiskMinor, currency }: { points: MrrPoint[]; atRiskMinor: number; currency: string }) {
    const max = Math.max(1, ...points.map((p) => p.mrrMinor));
    const last = points.length - 1;
    return (
        <div className={styles.chart} role="img" aria-label={`Recurring revenue over the last ${points.length} months`}>
            {points.map((p, i) => {
                const height = Math.max(2, (p.mrrMinor / max) * 100);
                const riskShare = i === last && p.mrrMinor > 0 ? Math.min(1, atRiskMinor / p.mrrMinor) : 0;
                const label = new Date(`${p.month}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });
                return (
                    <div key={p.month} className={styles.bar}>
                        <span className={styles.barValue}>{i === last ? money(p.mrrMinor, currency) : ""}</span>
                        <span className={styles.barTrack}>
                            <span className={`${styles.barFill} ${i === last ? styles.barNow : ""}`} style={{ height: `${height}%` }}>
                                {riskShare > 0 ? <span className={styles.barRisk} style={{ height: `${riskShare * 100}%` }} /> : null}
                            </span>
                        </span>
                        <span className={styles.barLabel}>{label}</span>
                    </div>
                );
            })}
        </div>
    );
}

/** One bar split into healthy, at risk and failed payments. */
function RevenueHealth({ trackedMinor, atRiskMinor, failedMinor, currency }: { trackedMinor: number; atRiskMinor: number; failedMinor: number; currency: string }) {
    const total = Math.max(trackedMinor, atRiskMinor + failedMinor, 1);
    const risk = Math.min(atRiskMinor, total);
    const failed = Math.min(failedMinor, total - risk);
    const healthy = Math.max(0, total - risk - failed);
    const pct = (n: number) => `${(n / total) * 100}%`;
    return (
        <div className={styles.health}>
            <div className={styles.healthBar} aria-hidden="true">
                <span className={styles.healthy} style={{ width: pct(healthy) }} />
                <span className={styles.atRisk} style={{ width: pct(risk) }} />
                <span className={styles.failed} style={{ width: pct(failed) }} />
            </div>
            <ul className={styles.legend}>
                <li><i className={styles.healthy} />Healthy <b>{money(healthy, currency)}</b></li>
                <li><i className={styles.atRisk} />At risk <b>{money(risk, currency)}</b></li>
                <li><i className={styles.failed} />Failed payments <b>{money(failed, currency)}</b></li>
            </ul>
        </div>
    );
}
