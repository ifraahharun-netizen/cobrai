"use client";

import { useEffect, useMemo, useState } from "react";
import { PRO_PLAN_HIGHLIGHTS, STARTER_PLAN_HIGHLIGHTS } from "@/lib/billing/planFeatures";
import type { User } from "firebase/auth";
import { ArrowRight, Check, CreditCard, Lock, LogOut, Mail, MessageCircle, PlugZap, RotateCcw, ShieldCheck, X } from "lucide-react";
import { CobraiLogo } from "@/components/brand/CobraiLogo";
import { SYNC_PAUSE_AFTER_DAYS } from "@/lib/billing/access-rules";

import { firstTimeThisSession, trackConversionEvent } from "@/lib/billing/trackClient";
import { signOutAndLeave } from "@/lib/signOut.client";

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
    currency?: string;
    summary: string;
};

type Props = {
    user: User;
    status: TrialStatus;
    /** "locked": shown when the trial has ended (default). "reminder": opened from the banner before it ends; closable. */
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

function initials(name: string) {
    return name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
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
        if (!visible) return;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => {
            document.body.style.overflow = previousOverflow;
        };
    }, [visible]);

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
    const deadlineMs = isReminder ? trialEndMs : syncStopsMs;
    const countdown = useCountdown(deadlineMs);

    if (!visible) {
        return null;
    }

    const endedOn = formatDate(status.trialEndsAt);
    const syncStopsOn = syncStopsMs ? formatDate(new Date(syncStopsMs).toISOString()) : null;
    const busy = checkoutLoading !== null;
    const syncPaused = !isReminder && syncStopsMs !== null && countdown === null;
    const plan = PLANS[recommended];
    const yearly = stake.atRiskMinor * 12;
    const maxRisk = Math.max(1, ...stake.topAccounts.map((a) => a.riskScore));

    const deadlineLabel = isReminder
        ? "Your trial ends in"
        : syncPaused
            ? null
            : "Live syncing stops in";

    return (
        <div
            className={styles.overlay}
            role="dialog"
            aria-modal="true"
            aria-labelledby="trial-report-title"
            aria-describedby="trial-report-subtitle"
        >
            <div className={styles.glowWrap} aria-hidden="true"><div className={styles.glow} /></div>
            <div className={styles.page}>
                <header className={styles.topBar}>
                    <CobraiLogo height={22} className={styles.brand} />
                    <span className={styles.topRight}>
                        {isReminder && onClose ? (
                            <button type="button" className={styles.iconButton} onClick={onClose} aria-label="Close">
                                <X size={16} strokeWidth={2} aria-hidden="true" />
                            </button>
                        ) : (
                            <>
                                <a
                                    className={styles.topLink}
                                    href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Help with my Cobrai account")}`}
                                    aria-label="Contact support"
                                >
                                    <Mail size={14} strokeWidth={1.8} aria-hidden="true" />
                                    <span className={styles.topLinkText}>Contact support</span>
                                </a>
                                <button
                                    type="button"
                                    className={styles.topLink}
                                    onClick={() => void signOutAndLeave()}
                                    aria-label="Sign out"
                                >
                                    <LogOut size={14} strokeWidth={1.8} aria-hidden="true" />
                                    <span className={styles.topLinkText}>Sign out</span>
                                </button>
                            </>
                        )}
                    </span>
                </header>

                <section className={styles.hero}>
                    <span className={styles.statusPill}>
                        <Lock size={12} strokeWidth={2} aria-hidden="true" />
                        {isReminder
                            ? status.daysRemaining > 0 ? `Trial ends in ${plural(status.daysRemaining, "day")}` : "Trial ends today"
                            : endedOn ? `Your trial ended on ${endedOn}` : "Your trial has ended"}
                    </span>

                    <h1 id="trial-report-title" className={styles.title}>
                        {recoverableMinor > 0 ? (
                            <>
                                <em>{money(recoverableMinor, currency)}</em> a month is about to walk out the door
                            </>
                        ) : isReminder ? (
                            <>Keep Cobrai <em>watching</em> your revenue</>
                        ) : (
                            <>Your free trial has <em>ended</em></>
                        )}
                    </h1>

                    <p id="trial-report-subtitle" className={styles.subtitle}>
                        {stake.atRiskAccounts > 0
                            ? `${plural(stake.atRiskAccounts, "customer is", "customers are")} showing signs of leaving, worth ${money(yearly, currency)} a year. Cobrai has a next step ready for each one. Choose a plan to unlock them.`
                            : hasData
                                ? "Here's what Cobrai found in your business. Choose a plan to keep acting on it. Your data and history are kept."
                                : "Choose a plan to keep using Cobrai. Your workspace and settings are kept."}
                    </p>

                    {deadlineLabel && countdown ? (
                        <div className={styles.deadline} role="timer" aria-live="off">
                            <span className={styles.deadlineDot} aria-hidden="true" />
                            <span className={styles.deadlineLabel}>{deadlineLabel}</span>
                            <span className={styles.clock}>
                                <span><b>{countdown.days}</b>d</span>
                                <span><b>{countdown.hours}</b>h</span>
                                <span><b>{countdown.minutes}</b>m</span>
                            </span>
                            {!isReminder && syncStopsOn ? <span className={styles.deadlineNote}>on {syncStopsOn}, then your numbers go stale</span> : null}
                        </div>
                    ) : syncPaused ? (
                        <div className={`${styles.deadline} ${styles.deadlinePaused}`}>
                            <span className={styles.deadlineDot} aria-hidden="true" />
                            <span className={styles.deadlineLabel}>
                                Live syncing stopped{syncStopsOn ? ` on ${syncStopsOn}` : ""}. Your numbers are out of date until you choose a plan.
                            </span>
                        </div>
                    ) : null}

                    <div className={styles.heroActions}>
                        <button
                            type="button"
                            className={styles.primaryButton}
                            onClick={() => continueWithPlan(recommended)}
                            disabled={busy}
                        >
                            {checkoutLoading === recommended ? "Opening secure checkout…" : `Unlock Cobrai with ${plan.name}`}
                            {checkoutLoading === recommended ? null : <ArrowRight size={15} strokeWidth={2} aria-hidden="true" />}
                        </button>
                        <a href="#trial-plans" className={styles.ghostButton}>Compare plans</a>
                    </div>
                    <p className={styles.heroNote}>
                        From {money(plan.priceMinor, currency)}/month · Cancel anytime · Unlocks the moment you pay
                    </p>
                    {checkoutError ? (
                        <div className={styles.error} role="alert">{checkoutError}</div>
                    ) : null}
                </section>

                {stake.topAccounts.length > 0 ? (
                    <section className={styles.board} aria-labelledby="trial-accounts-title">
                        <div className={styles.boardHead}>
                            <h2 id="trial-accounts-title">Customers about to leave</h2>
                            <span className={styles.boardTotal}>{money(stake.atRiskMinor, currency)} MRR at risk</span>
                        </div>
                        <ul className={styles.accounts}>
                            {stake.topAccounts.map((account) => (
                                <li key={account.name} className={styles.account}>
                                    <span className={styles.avatar} aria-hidden="true">{initials(account.name)}</span>
                                    <span className={styles.accountMain}>
                                        <strong>{account.name}</strong>
                                        <span>{account.reason}</span>
                                    </span>
                                    <span className={styles.riskBar} aria-hidden="true">
                                        <span style={{ width: `${Math.round((account.riskScore / maxRisk) * 100)}%` }} />
                                    </span>
                                    <span className={styles.score} aria-label={`Risk ${account.riskScore} out of 100`}>{account.riskScore}</span>
                                    <span className={styles.mrr}>{money(account.mrrMinor, currency)}<small>/mo</small></span>
                                    {account.nextStep ? (
                                        <span className={styles.nextStep}>
                                            <Lock size={12} strokeWidth={2} aria-hidden="true" />
                                            <span className={styles.blurred} aria-hidden="true">{account.nextStep}</span>
                                            <span className={styles.srOnly}>Next step hidden until you choose a plan</span>
                                        </span>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                        {stake.atRiskAccounts > stake.topAccounts.length ? (
                            <p className={styles.boardFoot}>
                                + {plural(stake.atRiskAccounts - stake.topAccounts.length, "more account")} at risk
                            </p>
                        ) : null}
                    </section>
                ) : !hasData ? (
                    <section className={styles.connectCard}>
                        <PlugZap size={20} strokeWidth={1.8} aria-hidden="true" />
                        <div>
                            <h2>See what&apos;s at stake in your business</h2>
                            <p>Connect Stripe and Cobrai shows the revenue at risk before you choose a plan.</p>
                        </div>
                        <button type="button" className={styles.ghostButton} onClick={connectStripe} disabled={connecting}>
                            {connecting ? "Connecting…" : "Connect Stripe"}
                        </button>
                    </section>
                ) : null}

                {hasData ? (
                    <section className={styles.stats} aria-label="Your numbers">
                        <div>
                            <span>Revenue at risk</span>
                            <strong className={styles.risk}>{money(stake.atRiskMinor, currency)}</strong>
                            <small>a month · {plural(stake.atRiskAccounts, "account")}</small>
                        </div>
                        <div>
                            <span>Failed payments</span>
                            <strong>{money(stake.failedPaymentsMinor, currency)}</strong>
                            <small>{plural(stake.failedPayments, "unpaid invoice")}</small>
                        </div>
                        <div>
                            <span>Revenue tracked</span>
                            <strong>{money(stake.mrrTrackedMinor, currency)}</strong>
                            <small>a month, from your billing</small>
                        </div>
                        <div>
                            <span>During your trial</span>
                            <strong>{impact.highRiskAccounts.toLocaleString("en-GB")}</strong>
                            <small>
                                {savedSoFar.length > 0
                                    ? savedSoFar[0]
                                    : `${impact.highRiskAccounts === 1 ? "risk" : "risks"} flagged across ${plural(impact.accountsMonitored, "account")}`}
                            </small>
                        </div>
                    </section>
                ) : null}

                <section id="trial-plans" className={styles.plansSection} aria-labelledby="trial-plans-title">
                    <div className={styles.plansHead}>
                        <h2 id="trial-plans-title">Choose your <em>plan</em></h2>
                        <p>{recommendation}</p>
                    </div>
                    <div className={styles.plans}>
                        {(["starter", "pro"] as PaidTier[]).map((tier) => {
                            const option = PLANS[tier];
                            const isRecommended = tier === recommended;
                            const payback = paybackLine(tier);
                            return (
                                <article key={tier} className={`${styles.plan} ${isRecommended ? styles.planRecommended : ""}`}>
                                    <div className={styles.planTop}>
                                        <h3>{option.name}</h3>
                                        {isRecommended ? <span className={styles.badge}>Recommended for you</span> : null}
                                    </div>
                                    <p className={styles.price}>
                                        {money(option.priceMinor, currency)}<span>/month</span>
                                    </p>
                                    <p className={styles.planTagline}>{option.tagline}</p>
                                    {payback ? <p className={styles.payback}>{payback}</p> : null}
                                    <ul>
                                        {option.features.map((feature) => (
                                            <li key={feature}>
                                                <Check size={14} strokeWidth={2.2} aria-hidden="true" />
                                                {feature}
                                            </li>
                                        ))}
                                    </ul>
                                    <button
                                        type="button"
                                        className={isRecommended ? styles.planButtonPrimary : styles.planButton}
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
                </section>

                <footer className={styles.trustRow}>
                    <span><CreditCard size={14} strokeWidth={1.8} aria-hidden="true" /> Secure checkout by Stripe</span>
                    <span><RotateCcw size={14} strokeWidth={1.8} aria-hidden="true" /> Cancel anytime</span>
                    <span><ShieldCheck size={14} strokeWidth={1.8} aria-hidden="true" /> Your data and history are kept</span>
                    <a
                        className={styles.talkLink}
                        href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Question about Cobrai plans")}`}
                        onClick={() => trackConversionEvent(user, "talk_to_us_clicked", { from: mode })}
                    >
                        <MessageCircle size={14} strokeWidth={1.8} aria-hidden="true" /> Not sure yet? Talk to us
                    </a>
                </footer>
            </div>
        </div>
    );
}
