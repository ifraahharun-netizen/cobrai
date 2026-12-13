"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { onAuthStateChanged, type User } from "firebase/auth";
import { getFirebaseAuth } from "@/lib/firebase.client";
import { Download, Search } from "lucide-react";
import styles from "./outcomes.module.css";
import { getUpgradeMessage } from "@/lib/permissions";

type OutcomeFilter = "all" | "success" | "pending" | "failed";
type ProgressKind = "email" | "retry_payment" | "notification";
type ConfidenceLevel = "High" | "Medium" | "Low";

type RetentionSignal = {
    label: string;
    severity: "low" | "medium" | "high";
};

type ProgressRow = {
    id: string;
    accountId?: string;
    customerId?: string;
    account: string;
    email?: string | null;
    action: string;
    aiReason: string;
    aiRecommendation?: string;
    aiSignals?: RetentionSignal[];
    outcome: "success" | "pending" | "failed";
    mrrSavedMinor: number;
    riskScore: number;
    effectivenessScore?: number;
    confidence?: ConfidenceLevel;
    date: string;
    kind?: ProgressKind;
};

type ApiResponse = {
    ok?: boolean;
    mode?: "demo" | "live";
    workspaceTier?: string;
    trialEndsAt?: string | null;
    locked?: boolean;
    requiredPlan?: string;
    message?: string;
    currency?: string;
    connectedIntegrations?: string[];
    kpis?: {
        mrrProtectedMinor: number;
        accountsSaved: number;
        actionsExecuted: number;
        successRate: number;
        mrrProtectedPct: number;
        accountsSavedPct: number;
        actionsExecutedPct: number;
        successRatePct: number;
    };
    previous?: {
        mrrProtectedMinor: number;
        accountsSaved: number;
        actionsExecuted: number;
        successRate: number | null;
    } | null;
    aiInsight?: {
        headline: string;
        summary: string;
        confidence: ConfidenceLevel;
        nextBestAction: string;
        topDriver?: string;
    };
    nextPriorityAccounts?: {
        id: string;
        account: string;
        aiReason: string;
        aiAction?: string;
        mrrMinor: number;
        riskScore: number;
    }[];
    progressBreakdown?: ProgressRow[];
};

function formatMoney(minor?: number | null, currency = "GBP") {
    const safeCurrency = /^[A-Z]{3}$/.test(currency) ? currency : "GBP";

    return new Intl.NumberFormat("en-GB", {
        style: "currency",
        currency: safeCurrency,
        maximumFractionDigits: 0,
    }).format((Number(minor || 0) || 0) / 100);
}

function formatDate(value?: string) {
    if (!value) return "—";

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";

    return date.toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
    });
}
/** The figures cover this calendar month so far. */
function formatActivityWindow() {
    const end = new Date();
    const start = new Date(end.getFullYear(), end.getMonth(), 1);

    const formatter = new Intl.DateTimeFormat("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
    });

    return `${formatter.format(start)} – ${formatter.format(end)}`;
}

function escapeCsvValue(value: string | number | null | undefined) {
    const safeValue = String(value ?? "");
    return `"${safeValue.replaceAll('"', '""')}"`;
}

function fallbackEmail() {
    return "No email available";
}

function cleanText(value?: string | null) {
    return String(value || "")
        .replaceAll("_", " ")
        .replace(/\s+/g, " ")
        .trim();
}

/** "vs last month" line for a KPI, from last month's real figure. */
function trendLabel(
    current: number,
    previous: number | null | undefined,
    type: "money" | "number" | "rate",
    currency = "GBP"
) {
    if (previous === null || previous === undefined) {
        return { tone: "flat" as const, text: "No results last month to compare" };
    }

    const shown =
        type === "money" ? formatMoney(previous, currency) : type === "rate" ? `${previous}%` : String(previous);

    if (current === previous) {
        return { tone: "flat" as const, text: `Same as last month (${shown})` };
    }

    const up = current > previous;
    const arrow = up ? "↑" : "↓";
    const tone = up ? ("up" as const) : ("down" as const);

    if (type === "rate") {
        return { tone, text: `${Math.abs(current - previous)} pts ${arrow} vs ${shown} last month` };
    }
    if (previous === 0) {
        return { tone, text: `${arrow} vs ${shown} last month` };
    }

    const pct = Math.round((Math.abs(current - previous) / previous) * 100);
    return { tone, text: `${pct}% ${arrow} vs ${shown} last month` };
}

function outcomeLabel(outcome: ProgressRow["outcome"] | OutcomeFilter) {
    if (outcome === "success") return "Success";
    if (outcome === "failed") return "Failed";
    if (outcome === "pending") return "Pending";
    return "All";
}

export default function ProgressPage() {
    const router = useRouter();

    const [status, setStatus] = useState<"checking" | "authed" | "guest">("checking");
    const [user, setUser] = useState<User | null>(null);
    const [data, setData] = useState<ApiResponse | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [locked, setLocked] = useState(false);
    const [claudeRead, setClaudeRead] = useState<NonNullable<ApiResponse["aiInsight"]> | null>(null);
    const [claudeLoading, setClaudeLoading] = useState(false);
    const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>("all");
    const [page, setPage] = useState(1);
    const [searchQuery, setSearchQuery] = useState("");

    const rowsPerPage = 10;

    useEffect(() => {
        const auth = getFirebaseAuth();

        const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
            if (!firebaseUser) {
                setStatus("guest");
                setUser(null);
                setLoading(false);
                router.replace("/login");
                return;
            }

            setUser(firebaseUser);
            setStatus("authed");
        });

        return () => unsubscribe();
    }, [router]);

    useEffect(() => {
        if (status !== "authed" || !user) return;

        const currentUser = user;
        let cancelled = false;

        async function loadProgress() {
            try {
                setLoading(true);
                setError(null);

                const token = await currentUser.getIdToken();

                const res = await fetch("/api/progress", {
                    method: "GET",
                    cache: "no-store",
                    headers: {
                        Authorization: `Bearer ${token}`,
                    },
                });

                const json = (await res.json()) as ApiResponse & { error?: string };

                if (res.status === 403 || json.locked) {
                    if (!cancelled) {
                        setLocked(true);
                        setError(json.message || getUpgradeMessage("retention-impact").description);
                        setData(null);
                    }
                    return;
                }

                if (!res.ok || json.ok === false) {
                    throw new Error(
                        json.message ||
                        json.error ||
                        "Progress API failed"
                    );
                }

                if (!cancelled) {
                    setData(json);
                }
            } catch (err) {
                console.error("Failed to load progress", err);

                if (!cancelled) {
                    setError("Something went wrong loading your outcomes. Refresh to try again.");
                    setData(null);
                }
            } finally {
                if (!cancelled) setLoading(false);
            }
        }

        void loadProgress();

        return () => {
            cancelled = true;
        };
    }, [status, user]);

    const kpis = data?.kpis;
    const currency = data?.currency || "GBP";

    const progressRows = useMemo(() => {
        const rows = Array.isArray(data?.progressBreakdown)
            ? data.progressBreakdown
            : [];

        const filteredByOutcome =
            outcomeFilter === "all"
                ? rows
                : rows.filter((row) => row.outcome === outcomeFilter);

        const query = searchQuery.trim().toLowerCase();

        if (!query) return filteredByOutcome;

        return filteredByOutcome.filter((row) =>
            [
                row.account,
                row.email,
                row.action,
                row.aiReason,
                row.aiRecommendation,
            ]
                .join(" ")
                .toLowerCase()
                .includes(query)
        );
    }, [data?.progressBreakdown, outcomeFilter, searchQuery]);

    const totalPages = Math.max(1, Math.ceil(progressRows.length / rowsPerPage));
    const safePage = Math.min(page, totalPages);

    const visibleRows =
        progressRows.length > 0
            ? progressRows.slice((safePage - 1) * rowsPerPage, safePage * rowsPerPage)
            : [];

    // Impact story, all derived from the actions the API already returns.
    const impact = useMemo(() => {
        const rows = Array.isArray(data?.progressBreakdown) ? data.progressBreakdown : [];
        const kindOf = (row: ProgressRow): ProgressKind =>
            row.kind ?? (/payment|retry|invoice|billing/i.test(row.action) ? "retry_payment" : "email");

        const counts = { success: 0, pending: 0, failed: 0 };
        for (const row of rows) counts[row.outcome] += 1;

        const byKind = (["email", "retry_payment", "notification"] as ProgressKind[]).map((kind) => {
            const ofKind = rows.filter((row) => kindOf(row) === kind);
            const won = ofKind.filter((row) => row.outcome === "success");
            const lost = ofKind.filter((row) => row.outcome === "failed");
            const decided = won.length + lost.length;
            return {
                kind,
                label:
                    kind === "email" ? "Retention emails" : kind === "retry_payment" ? "Payment recovery" : "Notifications",
                total: ofKind.length,
                success: won.length,
                failed: lost.length,
                pending: ofKind.length - decided,
                successRate: decided ? Math.round((won.length / decided) * 100) : null,
                savedMinor: won.reduce((sum, row) => sum + Number(row.mrrSavedMinor || 0), 0),
            };
        });

        const topSaves = rows
            .filter((row) => row.outcome === "success")
            .sort((a, b) => Number(b.mrrSavedMinor || 0) - Number(a.mrrSavedMinor || 0))
            .slice(0, 5);

        return { total: rows.length, counts, byKind, topSaves };
    }, [data?.progressBreakdown]);

    const previous = data?.previous ?? null;

    const mrrTrend = trendLabel(
        Number(kpis?.mrrProtectedMinor || 0),
        previous?.mrrProtectedMinor,
        "money",
        currency
    );

    const accountsTrend = trendLabel(Number(kpis?.accountsSaved || 0), previous?.accountsSaved, "number");

    const hasResults = impact.counts.success + impact.counts.failed > 0;
    const successTrend = hasResults
        ? trendLabel(Number(kpis?.successRate || 0), previous?.successRate, "rate")
        : { tone: "flat" as const, text: "No results yet this month" };

    useEffect(() => {
        setPage(1);
    }, [outcomeFilter]);

    // Claude's read of the same figures; the instant summary shows until it arrives.
    useEffect(() => {
        if (!user || !data?.kpis) return;

        const rows = Array.isArray(data.progressBreakdown) ? data.progressBreakdown : [];
        const major = (minor?: number | null) => Math.round(Number(minor || 0)) / 100;
        const snapshot = {
            currency: data.currency || "GBP",
            source: data.mode === "live" ? "live" : "demo",
            outcomeWindowDays: 7,
            thisMonth: {
                mrrProtected: major(data.kpis.mrrProtectedMinor),
                accountsSaved: Number(data.kpis.accountsSaved || 0),
                actions: rows.length,
                success: impact.counts.success,
                failed: impact.counts.failed,
                pending: impact.counts.pending,
                successRate: hasResults ? Number(data.kpis.successRate || 0) : null,
            },
            lastMonth: data.previous
                ? {
                    mrrProtected: major(data.previous.mrrProtectedMinor),
                    accountsSaved: data.previous.accountsSaved,
                    actions: data.previous.actionsExecuted,
                    successRate: data.previous.successRate,
                }
                : null,
            byAction: impact.byKind
                .filter((item) => item.total > 0)
                .map((item) => ({
                    action: item.label,
                    runs: item.total,
                    success: item.success,
                    failed: item.failed,
                    saved: major(item.savedMinor),
                })),
            biggestSaves: impact.topSaves.map((row) => ({
                account: row.account.slice(0, 120),
                action: row.action.slice(0, 60),
                saved: major(row.mrrSavedMinor),
            })),
            failed: rows
                .filter((row) => row.outcome === "failed")
                .slice(0, 6)
                .map((row) => ({
                    account: row.account.slice(0, 120),
                    action: row.action.slice(0, 60),
                    reason: cleanText(row.aiReason).slice(0, 200),
                })),
            // The server's at-risk list, so this doesn't wait for the slower recommendations.
            needsAttention: (data.nextPriorityAccounts ?? []).slice(0, 4).map((item) => ({
                account: item.account.slice(0, 120),
                reason: cleanText(item.aiAction || item.aiReason).slice(0, 200),
                riskScore: Math.min(100, Math.max(0, Math.round(item.riskScore))),
                mrr: major(item.mrrMinor),
            })),
        };

        let cancelled = false;

        (async () => {
            try {
                setClaudeLoading(true);
                const token = await user.getIdToken();
                const res = await fetch("/api/progress/summary", {
                    method: "POST",
                    cache: "no-store",
                    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                    body: JSON.stringify({ snapshot }),
                });
                const json = (await res.json().catch(() => null)) as { read?: ApiResponse["aiInsight"] } | null;
                if (!cancelled) setClaudeRead(res.ok && json?.read ? json.read : null);
            } catch (err) {
                console.error("Claude outcomes read failed", err);
                if (!cancelled) setClaudeRead(null);
            } finally {
                if (!cancelled) setClaudeLoading(false);
            }
        })();

        return () => {
            cancelled = true;
        };
        // Runs once per load of the figures.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user, data]);

    const insight = claudeRead ?? data?.aiInsight ?? null;

    function goToAccount(id?: string) {
        if (!id) return;
        router.push(`/dashboard/accounts-at-risk/${id}`);
    }

    if (status === "checking" || loading) {
        return (
            <main className={styles.page}>
                <div className={styles.centerState}>
                    <div className={styles.loader} />
                    <p>Loading outcomes...</p>
                </div>
            </main>
        );
    }

    if (error) {
        return (
            <main className={styles.page}>
                <div className={styles.errorBox}>
                    <strong>{locked ? "Outcomes is a Pro feature" : "Outcomes could not load"}</strong>
                    <p>{error}</p>
                    {locked ? (
                        <button
                            type="button"
                            className={styles.consoleButton}
                            onClick={() => router.push("/dashboard/settings?tab=manage-plan")}
                        >
                            Upgrade to Pro
                        </button>
                    ) : null}
                </div>
            </main>
        );
    }
    const activityWindow = formatActivityWindow();

    function downloadCsv() {
        const csvRows = progressRows.map((row) => ({
            Account: row.account,
            Email: row.email || fallbackEmail(),
            Reason: cleanText(row.aiReason),
            Action: row.action,
            Outcome: outcomeLabel(row.outcome),
            "Revenue protected": formatMoney(row.mrrSavedMinor, currency),
            "Risk score": row.riskScore,
            Date: formatDate(row.date),
        }));

        const headers = Object.keys(csvRows[0] || {
            Account: "",
            Email: "",
            Reason: "",
            Action: "",
            Outcome: "",
            "Revenue protected": "",
            "Risk score": "",
            Date: "",
        });

        const csvContent = [
            headers.map(escapeCsvValue).join(","),
            ...csvRows.map((row) =>
                headers.map((header) => escapeCsvValue(row[header as keyof typeof row])).join(",")
            ),
        ].join("\n");

        const blob = new Blob([csvContent], {
            type: "text/csv;charset=utf-8;",
        });

        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");

        link.href = url;
        link.download = `cobrai-retention-activity-${new Date().toISOString().slice(0, 10)}.csv`;
        link.click();

        URL.revokeObjectURL(url);
    }

    const tiles = [
        { label: "MRR protected", value: formatMoney(kpis?.mrrProtectedMinor, currency), trend: mrrTrend },
        { label: "Accounts saved", value: String(Number(kpis?.accountsSaved || 0)), trend: accountsTrend },
        {
            label: "Success rate",
            value: hasResults ? `${Number(kpis?.successRate || 0)}%` : "—",
            trend: successTrend,
        },
        {
            label: "Waiting on results",
            value: String(impact.counts.pending),
            trend: {
                tone: "flat" as const,
                text: impact.counts.pending
                    ? "Each gets a result within 7 days"
                    : "Nothing waiting",
            },
        },
    ];

    const kindRows = impact.byKind.filter((item) => item.total > 0);
    const filterCount = (filter: OutcomeFilter) =>
        filter === "all" ? impact.total : impact.counts[filter];

    return (
        <main className={styles.page}>
            <div className={styles.content}>
                <header className={styles.header}>
                    <div>
                        <h1 className={styles.title}>Outcomes</h1>
                        <p className={styles.subtitle}>What your retention actions achieved this month.</p>
                    </div>

                    <div className={styles.headerActions}>
                        <span className={styles.windowLabel}>{activityWindow}</span>
                        <button
                            type="button"
                            className={styles.consoleButton}
                            onClick={downloadCsv}
                            disabled={progressRows.length === 0}
                        >
                            <Download size={14} strokeWidth={1.8} aria-hidden="true" />
                            Download CSV
                        </button>
                    </div>
                </header>

                <section className={styles.kpiGrid} aria-label="This month">
                    {tiles.map((tile) => (
                        <div key={tile.label} className={styles.kpi}>
                            <span className={styles.kpiLabel}>{tile.label}</span>
                            <strong className={styles.kpiValue}>{tile.value}</strong>
                            <span className={`${styles.kpiSub} ${styles[`tone_${tile.trend.tone}`]}`}>
                                {tile.trend.text}
                            </span>
                        </div>
                    ))}
                </section>

                {insight?.headline ? (
                    <section className={styles.summary} aria-label="Summary" aria-busy={claudeLoading}>
                        <div className={styles.summaryBody}>
                            <span className={styles.summarySource}>
                                {claudeRead
                                    ? "Summary by Claude"
                                    : claudeLoading
                                        ? "Claude is reading your results…"
                                        : "Summary"}
                            </span>
                            <h2 className={styles.summaryHeadline}>{insight.headline}</h2>
                            {insight.summary ? <p className={styles.summaryText}>{insight.summary}</p> : null}
                        </div>
                        {insight.nextBestAction ? (
                            <div className={styles.summaryNext}>
                                <span>Next best action</span>
                                <p>{insight.nextBestAction}</p>
                            </div>
                        ) : null}
                    </section>
                ) : null}

                <section className={styles.section} aria-labelledby="working-title">
                    <div className={styles.sectionHead}>
                        <h2 id="working-title" className={styles.sectionTitle}>What&apos;s working</h2>
                        <p className={styles.sectionText}>Results by type of action this month.</p>
                    </div>

                    <div className={styles.panel}>
                        {kindRows.length ? (
                            <table className={styles.table}>
                                <thead>
                                    <tr>
                                        <th>Action</th>
                                        <th className={styles.num}>Runs</th>
                                        <th className={styles.num}>Worked</th>
                                        <th className={styles.num}>Failed</th>
                                        <th className={styles.num}>Waiting</th>
                                        <th className={styles.num}>Success rate</th>
                                        <th className={styles.num}>MRR protected</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {kindRows.map((item) => (
                                        <tr key={item.kind}>
                                            <td className={styles.strong}>{item.label}</td>
                                            <td className={styles.num}>{item.total}</td>
                                            <td className={styles.num}>{item.success}</td>
                                            <td className={styles.num}>{item.failed}</td>
                                            <td className={styles.num}>{item.pending}</td>
                                            <td className={styles.num}>
                                                {item.successRate === null ? "—" : `${item.successRate}%`}
                                            </td>
                                            <td className={styles.num}>{formatMoney(item.savedMinor, currency)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        ) : (
                            <p className={styles.empty}>
                                Send a retention email or a card update link from an account to see what works.
                            </p>
                        )}
                    </div>
                </section>

                <section className={styles.section} aria-labelledby="actions-title">
                    <div className={styles.sectionHead}>
                        <h2 id="actions-title" className={styles.sectionTitle}>All actions</h2>
                        <p className={styles.sectionText}>Every retention action this month and its result.</p>
                    </div>

                    <div className={styles.toolbar}>
                        <div className={styles.tabs} role="tablist" aria-label="Filter by result">
                            {(["all", "success", "pending", "failed"] as OutcomeFilter[]).map((filter) => (
                                <button
                                    key={filter}
                                    type="button"
                                    role="tab"
                                    aria-selected={outcomeFilter === filter}
                                    className={outcomeFilter === filter ? styles.tabActive : undefined}
                                    onClick={() => setOutcomeFilter(filter)}
                                >
                                    {filter === "pending" ? "Waiting" : outcomeLabel(filter)}
                                    <span className={styles.tabCount}>{filterCount(filter)}</span>
                                </button>
                            ))}
                        </div>

                        <label className={styles.search}>
                            <Search size={14} strokeWidth={1.8} aria-hidden="true" />
                            <input
                                value={searchQuery}
                                onChange={(event) => setSearchQuery(event.target.value)}
                                placeholder="Search account"
                                aria-label="Search account"
                                type="search"
                            />
                        </label>
                    </div>

                    <div className={styles.panel}>
                        {progressRows.length > 0 ? (
                            <>
                                <table className={styles.table}>
                                    <thead>
                                        <tr>
                                            <th>Account</th>
                                            <th>Action</th>
                                            <th>Result</th>
                                            <th className={styles.num}>MRR protected</th>
                                            <th className={styles.num}>Risk</th>
                                            <th>Date</th>
                                        </tr>
                                    </thead>

                                    <tbody>
                                        {visibleRows.map((row, index) => {
                                            const riskScore = Math.max(0, Math.min(100, Math.round(Number(row.riskScore || 0))));
                                            const id = row.customerId || row.accountId;

                                            return (
                                                <tr
                                                    key={`${row.id}-${index}`}
                                                    className={id ? styles.clickRow : undefined}
                                                    onClick={() => goToAccount(id)}
                                                >
                                                    <td>
                                                        <div className={styles.strong}>{row.account}</div>
                                                        <div className={styles.muted}>{row.email || fallbackEmail()}</div>
                                                    </td>

                                                    <td>
                                                        <div>{row.action}</div>
                                                        <div className={styles.muted}>{cleanText(row.aiReason)}</div>
                                                    </td>

                                                    <td>
                                                        <span className={`${styles.status} ${styles[`status_${row.outcome}`]}`}>
                                                            {row.outcome === "pending" ? "Waiting" : outcomeLabel(row.outcome)}
                                                        </span>
                                                    </td>

                                                    <td className={styles.num}>
                                                        {row.outcome === "success" ? formatMoney(row.mrrSavedMinor, currency) : "—"}
                                                    </td>

                                                    <td className={styles.num}>{riskScore || "—"}</td>

                                                    <td className={styles.muted}>{formatDate(row.date)}</td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>

                                <div className={styles.footer}>
                                    <span>
                                        {(safePage - 1) * rowsPerPage + 1}–
                                        {Math.min(safePage * rowsPerPage, progressRows.length)} of {progressRows.length}
                                    </span>

                                    <div className={styles.pager}>
                                        <button
                                            type="button"
                                            className={styles.consoleButton}
                                            disabled={safePage === 1}
                                            onClick={() => setPage(Math.max(1, safePage - 1))}
                                        >
                                            Previous
                                        </button>
                                        <button
                                            type="button"
                                            className={styles.consoleButton}
                                            disabled={safePage === totalPages}
                                            onClick={() => setPage(Math.min(totalPages, safePage + 1))}
                                        >
                                            Next
                                        </button>
                                    </div>
                                </div>
                            </>
                        ) : (
                            <p className={styles.empty}>
                                {searchQuery.trim()
                                    ? "No actions match that search."
                                    : "Actions you send from Cobrai appear here with their result."}
                            </p>
                        )}
                    </div>
                </section>
            </div>
        </main>
    );
}
