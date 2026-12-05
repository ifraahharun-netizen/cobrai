import { AT_RISK_THRESHOLD } from "@/lib/risk/thresholds";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { PROMPT_VERSION } from "@/lib/ai/buildRunType";
import { DATA_PROVIDERS } from "@/lib/integrations/providers";
import { getWorkspaceIdFromRequest } from "@/lib/workspace.server";
import { writeDailyAccountRiskSnapshotsForWorkspace } from "@/lib/account-risk-snapshots";
import { paymentRequiredFromError } from "@/lib/billing/access";
import { getDemoDashboardData } from "@/lib/demo/dashboard";
import { getDemoStory } from "@/lib/demo/story";

type HistoryRow = {
  id: string;
  customerId: string | null;
  type: string;
  label: string;
  company: string | null;
  occurredAt: string;
  valueMinor?: number | null;
  email?: string | null;
};

type InsightKind = "adoption" | "billing" | "onboarding" | "support" | "usage";

type DashboardInsight = {
  title: string;
  text: string;
  kind: InsightKind;
  accountIds: string[];
};

type DashboardSummary = {
  ok: boolean;
  error?: string;
  tier?: "free" | "starter" | "pro" | "scale";
  demoMode?: boolean;
  trialEndsAt?: string | null;
  connectedIntegrations?: string[];

  executiveSummary?: {
    overview: string;
    biggestRisk: string;
    biggestOpportunity: string;
    recommendedPriority: string;

  };

  businessNarrative?: {
    headline: string;
    summary: string;
    businessHealth: string;
    churnPrediction: string;
    engagementAnalysis: string;
    revenueForecast: string;
  };

  kpis?: {
    totalMrr?: number;
    mrrAtRisk?: number;
    atRiskAccounts?: number;
    retentionPct?: number | null;
    churnPct?: number | null;
  };

  totalMrrTrend?: {
    current: number;
    previous: number;
  };

  mrrProtected?: {
    current: number;
    previous: number;
  };

  mrrAtRiskTrend?: {
    current: number;
    previous: number;
  };

  churnProxyTrend?: {
    current: number;
    previous: number;
  };

  accountsFlaggedTrend?: {
    current: number;
    previous: number;
  };

  mrrProtectedChart?: {
    months: string[];
    values: number[];
  };

  churnTrend?: {
    months: string[];
    values: number[];
    unavailable?: boolean;
  };

  insights?: DashboardInsight[];

  riskAccounts?: Array<{
    id: string;
    company: string;
    reason: string;
    risk: number;
    mrr?: number | null;
    tags?: string[];
    updatedAt?: string;
    email?: string | null;
  }>;

  opportunities?: Array<{
    id: string;
    company: string;
    email?: string | null;
    signal: string;
    upside: number;
    updatedAt?: string;
  }>;

  customerMix?: {
    active: number;
    trial: number;
    upgraded: number;
    newSubscribers: number;
  };

  activeUsers?: {
    last24Hours: ActiveUsersPoint[];
    last7Days: ActiveUsersPoint[];
  };

  activitySummary?: {
    windowLabel: string;
    newSubscriptions: number;
    newTrials: number;
    reactivations: number;
    failedSubscriptions: number;
  };

  history?: HistoryRow[];
};


type ActiveUsersPoint = {
  timestamp: string;
  value: number;
};

type EventForInsight = {
  id: string;
  type: string;
  occurredAt: Date;
  value: number | null;
  customer?: {
    id: string;
    name: string | null;
    email: string | null;
  } | null;
};

export const dynamic = "force-dynamic";

function monthKey(d: Date) {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function monthLabel(month: string) {
  const [, mm] = month.split("-");
  const labels = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return labels[Math.max(0, Math.min(11, Number(mm) - 1))];
}
function startOfUtcHour(date: Date) {
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      date.getUTCHours(),
      0,
      0,
      0
    )
  );
}

function addHours(date: Date, delta: number) {
  return new Date(date.getTime() + delta * 60 * 60 * 1000);
}

function buildActiveUsersSeries(
  events: EventForInsight[],
  now = new Date(),
  hours: number
): ActiveUsersPoint[] {
  const endHour = startOfUtcHour(now);
  const buckets = new Map<string, Set<string>>();

  for (let i = hours - 1; i >= 0; i--) {
    const hour = addHours(endHour, -i);
    buckets.set(hour.toISOString(), new Set());
  }

  for (const event of events) {
    const customerId = event.customer?.id;
    if (!customerId) continue;

    const hour = startOfUtcHour(event.occurredAt).toISOString();
    const bucket = buckets.get(hour);

    if (bucket) {
      bucket.add(customerId);
    }
  }

  return Array.from(buckets.entries()).map(([timestamp, customers]) => ({
    timestamp,
    value: customers.size,
  }));
}

function startOfUtcDay(date: Date) {
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      0,
      0,
      0,
      0
    )
  );
}

function addDays(date: Date, delta: number) {
  return new Date(date.getTime() + delta * 24 * 60 * 60 * 1000);
}

function buildDailyActiveUsersSeries(
  events: EventForInsight[],
  now = new Date(),
  days: number
): ActiveUsersPoint[] {
  const endDay = startOfUtcDay(now);
  const buckets = new Map<string, Set<string>>();

  for (let i = days - 1; i >= 0; i--) {
    const day = addDays(endDay, -i);
    buckets.set(day.toISOString(), new Set());
  }

  for (const event of events) {
    const customerId = event.customer?.id;
    if (!customerId) continue;

    const day = startOfUtcDay(event.occurredAt).toISOString();
    const bucket = buckets.get(day);

    if (bucket) {
      bucket.add(customerId);
    }
  }

  return Array.from(buckets.entries()).map(([timestamp, customers]) => ({
    timestamp,
    value: customers.size,
  }));
}

function humanizeType(type: string) {
  return type
    .replace(/[._-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function startOfUtcMonth(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function endOfUtcMonth(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0, 23, 59, 59, 999));
}

function previousMonth(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1));
}

function addMonths(date: Date, delta: number) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + delta, 1));
}

function dedupeLatestSnapshotPerCompany<T extends { companyName: string; snapshotDate: Date }>(rows: T[]) {
  const map = new Map<string, T>();

  for (const row of rows) {
    const existing = map.get(row.companyName);
    if (!existing || row.snapshotDate > existing.snapshotDate) {
      map.set(row.companyName, row);
    }
  }

  return Array.from(map.values());
}

function reasonKeyToKind(reasonKey: string): InsightKind {
  const key = (reasonKey || "").toLowerCase();

  if (key.includes("billing") || key.includes("payment") || key.includes("invoice")) return "billing";
  if (key.includes("onboard") || key.includes("activation")) return "onboarding";
  if (key.includes("support") || key.includes("ticket") || key.includes("sentiment")) return "support";
  if (key.includes("usage") || key.includes("login") || key.includes("engagement") || key.includes("inactive")) return "usage";
  return "adoption";
}

function formatCurrencyWhole(value: number) {
  return `£${Math.round(value).toLocaleString()}`;
}

function pluralize(count: number, singular: string, plural?: string) {
  if (count === 1) return singular;
  return plural ?? `${singular}s`;
}

function isUpgradeEvent(type: string) {
  const t = type.toLowerCase();
  return t.includes("upgrade") || t.includes("plan_upgraded") || t.includes("subscription_upgraded");
}

function isReactivationEvent(type: string) {
  const t = type.toLowerCase();
  return t.includes("reactivat");
}

function isProtectedRevenueEvent(type: string) {
  const t = type.toLowerCase();
  return (
    t.includes("recovered") ||
    t.includes("recovery") ||
    t.includes("saved") ||
    t.includes("retained") ||
    t.includes("retention_saved") ||
    t.includes("payment_recovered") ||
    t.includes("billing_recovered") ||
    t === "cancellation_reversed"
  );
}

function isEmailSentEvent(type: string) {
  const t = type.toLowerCase();
  return t.includes("email_sent") || t.includes("sent_email") || t.includes("message_sent");
}

function isEmailOpenedEvent(type: string) {
  const t = type.toLowerCase();
  return t.includes("email_opened") || t.includes("message_opened") || t.includes("opened_email");
}

function isEmailClickedEvent(type: string) {
  const t = type.toLowerCase();
  return t.includes("email_clicked") || t.includes("message_clicked") || t.includes("clicked_email");
}

function buildRiskInsights(
  risks: Array<{
    id: string;
    companyName: string;
    reasonKey: string;
    reasonLabel: string;
    riskScore: number;
    mrr: number | null;
  }>
): DashboardInsight[] {
  const groups: Record<InsightKind, typeof risks> = {
    adoption: [],
    billing: [],
    onboarding: [],
    support: [],
    usage: [],
  };

  for (const risk of risks) {
    groups[reasonKeyToKind(risk.reasonKey)].push(risk);
  }

  const sortedRisks = [...risks].sort((a, b) => {
    const aValue = Number(a.mrr || 0) * a.riskScore;
    const bValue = Number(b.mrr || 0) * b.riskScore;
    if (bValue !== aValue) return bValue - aValue;
    return b.riskScore - a.riskScore;
  });

  const insights: DashboardInsight[] = [];
  const usedIds = new Set<string>();

  const addInsight = (insight: DashboardInsight | null) => {
    if (!insight || !insight.accountIds.length) return;
    const dedupeKey = `${insight.title}-${insight.kind}`;
    if (insights.some((x) => `${x.title}-${x.kind}` === dedupeKey)) return;
    insight.accountIds.forEach((id) => usedIds.add(id));
    insights.push(insight);
  };

  const highestUrgency = sortedRisks[0];
  if (highestUrgency) {
    const accountCountAbove80 = risks.filter((r) => r.riskScore >= 80).length;
    const topMrr = Number(highestUrgency.mrr || 0);

    addInsight({
      title: "Highest urgency account",
      text:
        accountCountAbove80 > 1
          ? `${highestUrgency.companyName} is the most urgent churn risk, with ${accountCountAbove80} high-risk accounts now needing attention.`
          : `${highestUrgency.companyName} is the highest-priority churn risk right now${topMrr > 0 ? `, with ${formatCurrencyWhole(topMrr)} at risk` : ""}.`,
      kind: reasonKeyToKind(highestUrgency.reasonKey),
      accountIds: [highestUrgency.id],
    });
  }

  const driverRankings = (Object.entries(groups) as [InsightKind, typeof risks][])
    .map(([kind, rows]) => ({
      kind,
      rows,
      count: rows.length,
      totalMrr: rows.reduce((sum, r) => sum + Number(r.mrr || 0), 0),
      weightedRisk: rows.reduce((sum, r) => sum + r.riskScore * Math.max(1, Number(r.mrr || 0)), 0),
    }))
    .filter((x) => x.count > 0)
    .sort((a, b) => {
      if (b.totalMrr !== a.totalMrr) return b.totalMrr - a.totalMrr;
      if (b.count !== a.count) return b.count - a.count;
      return b.weightedRisk - a.weightedRisk;
    });

  const topDriver = driverRankings[0];
  if (topDriver) {
    const driverTextByKind: Record<InsightKind, string> = {
      adoption: "Low feature adoption is the biggest retention pressure right now.",
      billing: "Billing friction is the biggest retention pressure right now.",
      onboarding: "Incomplete onboarding is the biggest retention pressure right now.",
      support: "Support friction is the biggest retention pressure right now.",
      usage: "Usage decline is the biggest retention pressure right now.",
    };

    addInsight({
      title: "Top churn driver",
      text:
        topDriver.totalMrr > 0
          ? `${driverTextByKind[topDriver.kind]} ${pluralize(topDriver.count, "account")} in this group represent about ${formatCurrencyWhole(topDriver.totalMrr)} at risk.`
          : driverTextByKind[topDriver.kind],
      kind: topDriver.kind,
      accountIds: topDriver.rows.slice(0, 3).map((r) => r.id),
    });
  }

  const billingRows = groups.billing.slice().sort((a, b) => Number(b.mrr || 0) - Number(a.mrr || 0));
  if (billingRows.length > 0) {
    const billingMrr = billingRows.reduce((sum, row) => sum + Number(row.mrr || 0), 0);
    const worstBilling = billingRows[0];

    addInsight({
      title: "Billing risk needs attention",
      text:
        billingRows.length === 1
          ? `${worstBilling.companyName} has a billing-related retention risk${billingMrr > 0 ? ` worth about ${formatCurrencyWhole(billingMrr)}` : ""}.`
          : `${billingRows.length} accounts show billing-related churn risk${billingMrr > 0 ? `, with about ${formatCurrencyWhole(billingMrr)} exposed` : ""}.`,
      kind: "billing",
      accountIds: billingRows.slice(0, 3).map((r) => r.id),
    });
  }

  const onboardingRows = groups.onboarding.slice().sort((a, b) => Number(b.mrr || 0) - Number(a.mrr || 0));
  if (onboardingRows.length > 0) {
    const onboardingMrr = onboardingRows.reduce((sum, row) => sum + Number(row.mrr || 0), 0);

    addInsight({
      title: "Fastest recovery lever",
      text:
        onboardingRows.length === 1
          ? `Guided onboarding is the clearest next action for ${onboardingRows[0].companyName}${onboardingMrr > 0 ? ` and could protect about ${formatCurrencyWhole(onboardingMrr)}` : ""}.`
          : `Guided onboarding is the fastest recovery lever across ${onboardingRows.length} accounts${onboardingMrr > 0 ? `, representing about ${formatCurrencyWhole(onboardingMrr)} at risk` : ""}.`,
      kind: "onboarding",
      accountIds: onboardingRows.slice(0, 3).map((r) => r.id),
    });
  }

  const usageRows = groups.usage.slice().sort((a, b) => Number(b.mrr || 0) - Number(a.mrr || 0));
  if (insights.length < 3 && usageRows.length > 0) {
    const usageMrr = usageRows.reduce((sum, row) => sum + Number(row.mrr || 0), 0);

    addInsight({
      title: "Usage drop detected",
      text:
        usageRows.length === 1
          ? `${usageRows[0].companyName} is showing a usage decline${usageMrr > 0 ? ` with about ${formatCurrencyWhole(usageMrr)} at risk` : ""}.`
          : `${usageRows.length} accounts show a meaningful usage decline${usageMrr > 0 ? `, representing about ${formatCurrencyWhole(usageMrr)} at risk` : ""}.`,
      kind: "usage",
      accountIds: usageRows.slice(0, 3).map((r) => r.id),
    });
  }

  const supportRows = groups.support.slice().sort((a, b) => Number(b.mrr || 0) - Number(a.mrr || 0));
  if (insights.length < 3 && supportRows.length > 0) {
    const supportMrr = supportRows.reduce((sum, row) => sum + Number(row.mrr || 0), 0);

    addInsight({
      title: "Support friction rising",
      text:
        supportRows.length === 1
          ? `${supportRows[0].companyName} is showing support-related churn risk${supportMrr > 0 ? ` worth about ${formatCurrencyWhole(supportMrr)}` : ""}.`
          : `${supportRows.length} accounts show support friction${supportMrr > 0 ? `, with about ${formatCurrencyWhole(supportMrr)} exposed` : ""}.`,
      kind: "support",
      accountIds: supportRows.slice(0, 3).map((r) => r.id),
    });
  }

  const uncoveredHighRisk = sortedRisks.filter((r) => !usedIds.has(r.id) && r.riskScore >= 75);
  if (insights.length < 3 && uncoveredHighRisk.length > 0) {
    const totalUncoveredMrr = uncoveredHighRisk.reduce((sum, row) => sum + Number(row.mrr || 0), 0);

    addInsight({
      title: "Additional high-risk cluster",
      text:
        uncoveredHighRisk.length === 1
          ? `${uncoveredHighRisk[0].companyName} remains a high-risk account${totalUncoveredMrr > 0 ? ` with about ${formatCurrencyWhole(totalUncoveredMrr)} exposed` : ""}.`
          : `${uncoveredHighRisk.length} more high-risk accounts still need follow-up${totalUncoveredMrr > 0 ? `, representing about ${formatCurrencyWhole(totalUncoveredMrr)} at risk` : ""}.`,
      kind: reasonKeyToKind(uncoveredHighRisk[0].reasonKey),
      accountIds: uncoveredHighRisk.slice(0, 3).map((r) => r.id),
    });
  }

  return insights.slice(0, 3);
}

function buildProgressAndEmailInsights(events: EventForInsight[]): DashboardInsight[] {
  const insights: DashboardInsight[] = [];

  const protectedEvents = events.filter((e) => isProtectedRevenueEvent(e.type));
  if (protectedEvents.length > 0) {
    const protectedValue = protectedEvents.reduce((sum, e) => sum + Number(e.value || 0), 0);
    const uniqueCustomers = new Set(
      protectedEvents.map((e) => e.customer?.id).filter((id): id is string => Boolean(id))
    );
    const accountIds = Array.from(uniqueCustomers).slice(0, 3);

    insights.push({
      title: "Recent retention progress",
      text:
        uniqueCustomers.size > 0
          ? `${uniqueCustomers.size} ${pluralize(uniqueCustomers.size, "account")} recovered recently${protectedValue > 0 ? `, protecting about ${formatCurrencyWhole(protectedValue)}` : ""}.`
          : `${protectedEvents.length} positive retention event${protectedEvents.length === 1 ? "" : "s"} landed recently${protectedValue > 0 ? `, protecting about ${formatCurrencyWhole(protectedValue)}` : ""}.`,
      kind: "usage",
      accountIds,
    });
  }

  const sentEvents = events.filter((e) => isEmailSentEvent(e.type));
  const openedEvents = events.filter((e) => isEmailOpenedEvent(e.type));
  const clickedEvents = events.filter((e) => isEmailClickedEvent(e.type));

  if (sentEvents.length > 0 && (openedEvents.length > 0 || clickedEvents.length > 0)) {
    const sentCustomerIds = new Set(
      sentEvents.map((e) => e.customer?.id).filter((id): id is string => Boolean(id))
    );
    const openedCustomerIds = new Set(
      openedEvents.map((e) => e.customer?.id).filter((id): id is string => Boolean(id))
    );
    const clickedCustomerIds = new Set(
      clickedEvents.map((e) => e.customer?.id).filter((id): id is string => Boolean(id))
    );

    const openRate =
      sentCustomerIds.size > 0 ? Math.round((openedCustomerIds.size / sentCustomerIds.size) * 100) : 0;
    const clickRate =
      sentCustomerIds.size > 0 ? Math.round((clickedCustomerIds.size / sentCustomerIds.size) * 100) : 0;

    const surfacedIds = Array.from(
      clickedCustomerIds.size > 0 ? clickedCustomerIds : openedCustomerIds
    ).slice(0, 3);

    insights.push({
      title: "Email engagement update",
      text:
        clickedCustomerIds.size > 0
          ? `Retention emails are landing: about ${openRate}% opened and ${clickRate}% clicked recently.`
          : `Retention emails are getting traction: about ${openRate}% of recent recipients opened them.`,
      kind: "adoption",
      accountIds: surfacedIds,
    });
  } else if (sentEvents.length > 0 && openedEvents.length === 0 && clickedEvents.length === 0) {
    const sentCustomerIds = Array.from(
      new Set(sentEvents.map((e) => e.customer?.id).filter((id): id is string => Boolean(id)))
    ).slice(0, 3);

    insights.push({
      title: "Email follow-up pending",
      text: "Retention emails were sent recently, but there is no open or click activity recorded yet.",
      kind: "support",
      accountIds: sentCustomerIds,
    });
  }

  return insights.slice(0, 2);
}

function mergeInsights(priority: DashboardInsight[], fallback: DashboardInsight[], max = 3) {
  const merged: DashboardInsight[] = [];
  const seen = new Set<string>();

  for (const item of [...priority, ...fallback]) {
    const key = `${item.title}-${item.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
    if (merged.length >= max) break;
  }

  return merged;
}

function buildMonthSeries(now = new Date(), count = 6) {
  const months: string[] = [];

  for (let i = count - 1; i >= 0; i--) {
    months.push(monthKey(addMonths(startOfUtcMonth(now), -i)));
  }

  return months;
}

export async function GET(req: Request) {
  try {
    const workspaceId = await getWorkspaceIdFromRequest(req);

    const ws = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: {
        tier: true,
        demoMode: true,
        trialEndsAt: true,
        currency: true,
      },
    });

    // MRR sums cover the workspace's currency only (minor units).
    const workspaceCurrency = (ws?.currency || "GBP").toUpperCase();
    const inWorkspaceCurrency = {
      OR: [{ currency: null }, { currency: workspaceCurrency }],
    };

    const now = new Date();
    const currentMonthDate = startOfUtcMonth(now);
    const previousMonthDateValue = previousMonth(now);

    const thisMonth = monthKey(currentMonthDate);
    const prevMonth = monthKey(previousMonthDateValue);

    const currentMonthStart = startOfUtcMonth(now);
    const currentMonthEnd = endOfUtcMonth(now);
    const previousMonthStart = startOfUtcMonth(previousMonthDateValue);
    const previousMonthEnd = endOfUtcMonth(previousMonthDateValue);

    const last30DaysStart = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    const last7DaysStart = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const [mrrSnapshotCount, accountRiskCount, connectedIntegrations] = await Promise.all([
      prisma.mrrSnapshot.count({ where: { workspaceId } }),
      prisma.accountRisk.count({ where: { workspaceId } }),
      prisma.integration.findMany({
        where: { workspaceId, status: "connected", provider: { in: [...DATA_PROVIDERS] } },
        select: { provider: true },
      }),
    ]);


    const hasEnoughLiveData =
      connectedIntegrations.length > 0 &&
      (mrrSnapshotCount > 0 || accountRiskCount > 0);

    // Local dev shows demo data by default. Set COBRAI_FORCE_DEMO=false to run
    // the live path locally (e.g. against a Stripe test-mode connected
    // account); COBRAI_FORCE_DEMO=true forces demo data anywhere.
    const forceDemoEnv = process.env.COBRAI_FORCE_DEMO?.trim().toLowerCase();
    const forceDemo =
      forceDemoEnv === "true" ||
      (forceDemoEnv !== "false" && process.env.NODE_ENV === "development");

    const effectiveDemoMode =
      ws?.demoMode === true ||
      forceDemo;


    const isDemo = effectiveDemoMode === true;

    if (!isDemo && hasEnoughLiveData) {
      await writeDailyAccountRiskSnapshotsForWorkspace(workspaceId);
    }

    const months = buildMonthSeries(now, 6);

    const [
      currentMrrAgg,
      previousMrrAgg,
      risks,
      currentMonthSnapshots,
      previousMonthSnapshots,
      chartRows,
      subscriptionsCurrentMonth,
      subscriptionsLast30Days,
      invoicesLast30Days,
      eventsLast7Days,
      eventsLast30Days,
      eventsCurrentMonth,
      eventsPreviousMonth,
      customersRecent,
      protectedEvents,

      // NEW
      latestAnalyticsSnapshot,
      latestNarrative,
      latestInsightRun,
    ] = await Promise.all([
      prisma.mrrSnapshot.aggregate({
        where: {
          workspaceId,
          month: thisMonth,
          active: true,
          ...inWorkspaceCurrency,
        },
        _sum: { mrrMinor: true },
      }),

      prisma.mrrSnapshot.aggregate({
        where: {
          workspaceId,
          month: prevMonth,
          active: true,
          ...inWorkspaceCurrency,
        },
        _sum: { mrrMinor: true },
      }),

      prisma.accountRisk.findMany({
        where: { workspaceId },

        select: {
          id: true,
          companyName: true,
          reasonKey: true,
          reasonLabel: true,
          riskScore: true,
          mrr: true,
          updatedAt: true,
        },

        orderBy: [
          { riskScore: "desc" },
          { updatedAt: "desc" },
        ],

        take: 10,
      }),

      prisma.accountRiskSnapshot.findMany({
        where: {
          workspaceId,

          snapshotDate: {
            gte: currentMonthStart,
            lte: currentMonthEnd,
          },
        },

        select: {
          companyName: true,
          riskScore: true,
          mrrMinor: true,
          snapshotDate: true,
        },

        orderBy: {
          snapshotDate: "desc",
        },
      }),

      prisma.accountRiskSnapshot.findMany({
        where: {
          workspaceId,

          snapshotDate: {
            gte: previousMonthStart,
            lte: previousMonthEnd,
          },
        },

        select: {
          companyName: true,
          riskScore: true,
          mrrMinor: true,
          snapshotDate: true,
        },

        orderBy: {
          snapshotDate: "desc",
        },
      }),

      prisma.mrrSnapshot.findMany({
        where: {
          workspaceId,
          month: { in: months },
          ...inWorkspaceCurrency,
        },

        select: {
          month: true,
          mrrMinor: true,
          active: true,
          stripeCustomerId: true,
        },
      }),

      prisma.stripeSubscription.findMany({
        where: {
          workspaceId,

          createdAt: {
            gte: currentMonthStart,
            lte: currentMonthEnd,
          },
        },

        select: {
          id: true,
          stripeCustomerId: true,
          status: true,
          createdAt: true,
        },

        orderBy: {
          createdAt: "desc",
        },

        take: 100,
      }),

      prisma.stripeSubscription.findMany({
        where: {
          workspaceId,

          createdAt: {
            gte: last30DaysStart,
          },
        },

        select: {
          id: true,
          stripeCustomerId: true,
          status: true,
          createdAt: true,
        },

        orderBy: {
          createdAt: "desc",
        },

        take: 100,
      }),

      prisma.invoice.findMany({
        where: {
          workspaceId,
          paidAt: null,

          dueAt: {
            gte: last30DaysStart,
          },
        },

        select: {
          id: true,
          customerId: true,
          status: true,
          amount: true,
          dueAt: true,
        },

        orderBy: {
          dueAt: "desc",
        },

        take: 100,
      }),

      prisma.event.findMany({
        where: {
          workspaceId,
          occurredAt: {
            gte: last7DaysStart,
          },
        },
        select: {
          id: true,
          type: true,
          occurredAt: true,
          value: true,
          customer: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
        },
        orderBy: {
          occurredAt: "asc",
        },
      }),

      prisma.event.findMany({
        where: {
          workspaceId,

          occurredAt: {
            gte: last30DaysStart,
          },
        },

        select: {
          id: true,
          type: true,
          occurredAt: true,
          value: true,

          customer: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
        },

        orderBy: {
          occurredAt: "desc",
        },

        take: 100,
      }),

      prisma.event.findMany({
        where: {
          workspaceId,

          occurredAt: {
            gte: currentMonthStart,
            lte: currentMonthEnd,
          },
        },

        select: {
          id: true,
          type: true,
          occurredAt: true,
          value: true,
        },
      }),

      prisma.event.findMany({
        where: {
          workspaceId,

          occurredAt: {
            gte: previousMonthStart,
            lte: previousMonthEnd,
          },
        },

        select: {
          id: true,
          type: true,
          occurredAt: true,
          value: true,
        },
      }),

      prisma.customer.findMany({
        where: {
          workspaceId,
        },

        select: {
          id: true,
          name: true,
          email: true,
          stripeCustomerId: true,
          status: true,
          createdAt: true,
          updatedAt: true,
        },

        take: 1000,
      }),

      prisma.event.findMany({
        where: {
          workspaceId,
          occurredAt: { gte: addMonths(currentMonthStart, -5), lte: currentMonthEnd },
          value: { not: null },
        },
        select: { type: true, occurredAt: true, value: true },
      }),

      // =====================================================
      // NEW SNAPSHOT + AI DATA
      // =====================================================

      prisma.workspaceAnalyticsSnapshot.findFirst({
        where: {
          workspaceId,
        },

        orderBy: {
          snapshotDate: "desc",
        },
      }),

      prisma.aiWorkspaceNarrative.findFirst({
        where: {
          workspaceId,
        },

        orderBy: {
          createdAt: "desc",
        },
      }),

      prisma.insightRun.findFirst({
        where: {
          workspaceId,
          type: { endsWith: PROMPT_VERSION },
        },

        orderBy: {
          createdAt: "desc",
        },
      }),
    ]);

    const totalMrr = Math.round(Number(currentMrrAgg._sum.mrrMinor || 0) / 100);
    const previousTotalMrr = Math.round(Number(previousMrrAgg._sum.mrrMinor || 0) / 100);

    // AccountRisk.mrr is MAJOR units.
    const atRiskAgg = await prisma.accountRisk.aggregate({
      where: { workspaceId, riskScore: { gte: AT_RISK_THRESHOLD } },
      _sum: { mrr: true },
      _count: { _all: true },
    });
    const atRiskAccounts = atRiskAgg._count._all;
    const mrrAtRisk = Number(atRiskAgg._sum.mrr || 0);
    const hasMrrSnapshots = mrrSnapshotCount > 0;

    const customerByStripeId = new Map(
      customersRecent
        .filter((c) => c.stripeCustomerId)
        .map((c) => [
          c.stripeCustomerId as string,
          { id: c.id, name: c.name, email: c.email ?? null },
        ])
    );

    const liveRiskAccounts = risks.map((r) => {
      const customer =
        customersRecent.find((c) => c.name?.toLowerCase() === r.companyName.toLowerCase()) ?? null;

      return {
        id: r.id,
        company: r.companyName,
        reason: r.reasonLabel,
        risk: r.riskScore,
        mrr: typeof r.mrr === "number" ? r.mrr : null,
        tags: [reasonKeyToKind(r.reasonKey)],
        updatedAt: r.updatedAt.toISOString(),
        email: customer?.email ?? null,
      };
    });
    const eventsLast7DaysTyped = eventsLast7Days as EventForInsight[];
    const eventsLast30DaysTyped = eventsLast30Days as EventForInsight[];


    const riskInsights = buildRiskInsights(risks);
    const progressAndEmailInsights = buildProgressAndEmailInsights(eventsLast30DaysTyped); const liveInsights = mergeInsights(progressAndEmailInsights, riskInsights, 3);

    const currentMonthLatestPerCompany = dedupeLatestSnapshotPerCompany(currentMonthSnapshots);
    const previousMonthLatestPerCompany = dedupeLatestSnapshotPerCompany(previousMonthSnapshots);

    const currentFlaggedAccounts = currentMonthLatestPerCompany.filter((r) => r.riskScore >= 40);
    const previousFlaggedAccounts = previousMonthLatestPerCompany.filter((r) => r.riskScore >= 40);

    const currentMrrAtRiskFromSnapshots = Math.round(
      currentFlaggedAccounts.reduce((sum, row) => sum + Number(row.mrrMinor || 0), 0) / 100
    );

    const previousMrrAtRiskFromSnapshots = Math.round(
      previousFlaggedAccounts.reduce((sum, row) => sum + Number(row.mrrMinor || 0), 0) / 100
    );

    // Revenue saved per month, counted like the "MRR protected" KPI (not total MRR).
    const protectedByMonth = new Map<string, number>(months.map((month) => [month, 0]));
    for (const event of protectedEvents) {
      if (!isProtectedRevenueEvent(event.type)) continue;
      const month = monthKey(event.occurredAt);
      if (!protectedByMonth.has(month)) continue;
      protectedByMonth.set(month, (protectedByMonth.get(month) || 0) + Number(event.value || 0));
    }

    const liveMrrProtectedChart = {
      months: months.map(monthLabel),
      values: months.map((m) => Math.round(protectedByMonth.get(m) || 0)),
    };

    const activeCustomersByMonth = new Map<string, Set<string>>();
    for (const month of months) {
      activeCustomersByMonth.set(month, new Set());
    }

    for (const row of chartRows) {
      if (!row.active || !row.stripeCustomerId) continue;
      activeCustomersByMonth.get(row.month)?.add(row.stripeCustomerId);
    }

    const liveChurnValues: number[] = months.map((month, index) => {
      if (index === 0) return 0;

      const prevMonthKey = months[index - 1];
      const prevSet = activeCustomersByMonth.get(prevMonthKey) || new Set<string>();
      const currentSet = activeCustomersByMonth.get(month) || new Set<string>();

      if (prevSet.size === 0) return 0;

      let churned = 0;
      for (const customerId of prevSet) {
        if (!currentSet.has(customerId)) churned += 1;
      }

      return Number(((churned / prevSet.size) * 100).toFixed(1));
    });

    const latestChurnPct = liveChurnValues.length
      ? liveChurnValues[liveChurnValues.length - 1]
      : null;

    const previousChurnPct =
      liveChurnValues.length > 1
        ? liveChurnValues[liveChurnValues.length - 2]
        : latestChurnPct ?? 0;

    const stripeCustomerIds = Array.from(
      new Set(subscriptionsLast30Days.map((s) => s.stripeCustomerId).filter(Boolean))
    ) as string[];

    const invoiceCustomerIds = Array.from(
      new Set(invoicesLast30Days.map((i) => i.customerId).filter(Boolean))
    ) as string[];

    const [customerRowsByStripe, invoiceCustomers] = await Promise.all([
      prisma.customer.findMany({
        where: {
          workspaceId,
          stripeCustomerId: { in: stripeCustomerIds },
        },
        select: {
          id: true,
          stripeCustomerId: true,
          name: true,
          email: true,
        },
      }),
      prisma.customer.findMany({
        where: {
          workspaceId,
          id: { in: invoiceCustomerIds },
        },
        select: {
          id: true,
          name: true,
          email: true,
        },
      }),
    ]);

    const stripeCustomerMap = new Map<string, { id: string; name: string; email: string | null }>();
    for (const c of customerRowsByStripe) {
      if (c.stripeCustomerId) {
        stripeCustomerMap.set(c.stripeCustomerId, {
          id: c.id,
          name: c.name,
          email: c.email ?? null,
        });
      }
    }

    const customerIdMap = new Map<string, { id: string; name: string; email: string | null }>();
    for (const c of invoiceCustomers) {
      customerIdMap.set(c.id, {
        id: c.id,
        name: c.name,
        email: c.email ?? null,
      });
    }

    const currentMonthProtectedMrr = Math.round(
      eventsCurrentMonth
        .filter((e) => isProtectedRevenueEvent(e.type))
        .reduce((sum, e) => sum + Number(e.value || 0), 0)
    );

    const previousMonthProtectedMrr = Math.round(
      eventsPreviousMonth
        .filter((e) => isProtectedRevenueEvent(e.type))
        .reduce((sum, e) => sum + Number(e.value || 0), 0)
    );

    const liveNewTrials = subscriptionsLast30Days.filter((s) => s.status === "trialing").length;
    const liveNewSubscriptions = subscriptionsLast30Days.filter((s) => s.status !== "trialing").length;
    const liveReactivations = eventsLast30Days.filter((e) => isReactivationEvent(e.type)).length;
    const liveFailedSubscriptions = invoicesLast30Days.length;

    const currentMonthNewSubscribers = subscriptionsCurrentMonth.filter((s) => s.status !== "trialing").length;
    const currentMonthUpgrades = eventsCurrentMonth.filter((e) => isUpgradeEvent(e.type)).length;

    // Demo figures all come from the shared demo story (src/lib/demo/story.ts)
    // so the Dashboard, Metrics, Accounts and Claude agree.
    const demoStory = isDemo ? getDemoStory() : null;
    const demoDashboard = isDemo ? getDemoDashboardData("en-GB") : null;

    const newTrials = demoStory ? demoStory.subscribers.trials : liveNewTrials;
    const newSubscriptions = demoStory ? demoStory.subscribers.newThisMonth : liveNewSubscriptions;
    const reactivations = demoStory ? 2 : liveReactivations;
    const failedSubscriptions = demoStory ? demoStory.failedPayments.length : liveFailedSubscriptions;

    const eventHistory: HistoryRow[] = (eventsLast30Days as EventForInsight[])
      .map((e): HistoryRow | null => {
        if (!e.customer?.id) return null;

        return {
          id: `event_${e.id}`,
          customerId: e.customer.id,
          type: e.type,
          label: humanizeType(e.type),
          company: e.customer.name ?? null,
          occurredAt: e.occurredAt.toISOString(),
          valueMinor: typeof e.value === "number" ? Math.round(e.value * 100) : null,
          email: e.customer.email ?? null,
        };
      })
      .filter((item): item is HistoryRow => item !== null);

    const subscriptionHistory: HistoryRow[] = subscriptionsLast30Days
      .map((s): HistoryRow | null => {
        const customer = s.stripeCustomerId ? stripeCustomerMap.get(s.stripeCustomerId) : null;
        if (!customer) return null;

        return {
          id: `sub_${s.id}`,
          customerId: customer.id,
          type: s.status === "trialing" ? "trial_started" : "subscription_created",
          label: s.status === "trialing" ? "New trial" : "New subscription",
          company: customer.name,
          occurredAt: s.createdAt.toISOString(),
          valueMinor: null,
          email: customer.email ?? null,
        };
      })
      .filter((item): item is HistoryRow => item !== null);

    const invoiceHistory: HistoryRow[] = invoicesLast30Days
      .map((i): HistoryRow | null => {
        const customer = i.customerId ? customerIdMap.get(i.customerId) : null;
        if (!customer) return null;

        return {
          id: `invoice_${i.id}`,
          customerId: customer.id,
          type: "invoice_payment_failed",
          label: "Failed subscription",
          company: customer.name,
          occurredAt: i.dueAt.toISOString(),
          valueMinor: i.amount ?? null,
          email: customer.email ?? null,
        };
      })
      .filter((item): item is HistoryRow => item !== null);

    const liveHistory: HistoryRow[] = [...eventHistory, ...subscriptionHistory, ...invoiceHistory]
      .sort((a, b) => +new Date(b.occurredAt) - +new Date(a.occurredAt))
      .slice(0, 8);

    const demoHistory: HistoryRow[] = demoStory
      ? [
        ...demoStory.failedPayments.map((a, index) => ({
          id: `demo_failed_${a.id}`,
          customerId: a.id,
          type: "invoice_payment_failed",
          label: "Failed subscription",
          company: a.name,
          occurredAt: new Date(Date.now() - (index * 20 + 6) * 60 * 60 * 1000).toISOString(),
          valueMinor: a.signal.failedPaymentMinor ?? null,
          email: a.email ?? null,
        })),
        ...demoStory.saved.map((a, index) => ({
          id: `demo_saved_${a.id}`,
          customerId: a.id,
          type: a.signal.savedBy?.toLowerCase().includes("payment") ? "payment_recovered" : "cancellation_reversed",
          label: a.signal.savedBy ?? "Revenue saved",
          company: a.name,
          occurredAt: new Date(Date.now() - (index * 4 + 3) * 24 * 60 * 60 * 1000).toISOString(),
          valueMinor: a.signal.savedThisMonthMinor ?? null,
          email: a.email ?? null,
        })),
      ].sort((a, b) => +new Date(b.occurredAt) - +new Date(a.occurredAt))
      : [];

    const customerStatuses = customersRecent.map((c) => (c.status || "").toLowerCase());

    const customerMixLive = {
      active: customerStatuses.filter((s) => s === "active").length,
      trial: customerStatuses.filter((s) => s === "trialing" || s === "trial").length,
      upgraded: currentMonthUpgrades,
      newSubscribers: currentMonthNewSubscribers,
    };

    const customerMixDemo = demoStory
      ? {
        active: demoStory.subscribers.current,
        trial: demoStory.subscribers.trials,
        upgraded: demoStory.subscribers.upgrades,
        newSubscribers: demoStory.subscribers.newThisMonth,
      }
      : customerMixLive;

    const liveOpportunities = subscriptionsLast30Days.slice(0, 3).map((s, index) => {
      const customer = s.stripeCustomerId ? customerByStripeId.get(s.stripeCustomerId) : null;

      return {
        id: customer?.id ?? `opp_${index}`,
        company: customer?.name ?? "Growth account",
        email: customer?.email ?? null,
        signal: s.status === "trialing" ? "New trial started" : "New subscription started",
        upside: 99,
        updatedAt: s.createdAt.toISOString(),
      };
    });

    const demoOpportunities = demoDashboard?.opportunities ?? [];

    const persistedInsights =
      (
        latestInsightRun?.result as any
      )?.insights ?? liveInsights;

    const persistedExecutiveSummary =
      (
        latestInsightRun?.result as any
      )?.executiveSummary ?? null;

    const persistedBusinessNarrative =
      (
        latestInsightRun?.result as any
      )?.businessNarrative ?? null;


    const liveActiveUsers = {
      last24Hours: buildActiveUsersSeries(
        eventsLast7DaysTyped,
        now,
        24
      ),
      last7Days: buildDailyActiveUsersSeries(
        eventsLast7DaysTyped,
        now,
        7
      ),
    };

    const response: DashboardSummary = {
      ok: true,

      tier:
        (ws?.tier as
          | "free"
          | "starter"
          | "pro"
          | "scale") || "free",

      demoMode: effectiveDemoMode,

      trialEndsAt:
        ws?.trialEndsAt?.toISOString() ??
        null,

      connectedIntegrations:
        connectedIntegrations.map(
          (i) => i.provider
        ),

      // kpis money values are MINOR units (the Metrics page formats them
      // from minor). Live snapshot sums win over the stored analytics
      // snapshot, which can lag.
      kpis: demoStory ? {
        totalMrr: Math.round(demoStory.totalMrr.current * 100),
        mrrAtRisk: Math.round(demoStory.mrrAtRisk.current * 100),
        atRiskAccounts: demoStory.atRisk.length,
        retentionPct: Number((100 - demoStory.churnPct.current).toFixed(1)),
        churnPct: demoStory.churnPct.current,
      } : {
        totalMrr: hasMrrSnapshots
          ? Number(currentMrrAgg._sum.mrrMinor || 0)
          : Math.round(Number(latestAnalyticsSnapshot?.totalMrr ?? 0) * 100),

        mrrAtRisk: Math.round(mrrAtRisk * 100),

        atRiskAccounts,

        retentionPct:
          hasMrrSnapshots && latestChurnPct !== null
            ? Number((100 - latestChurnPct).toFixed(1))
            : latestAnalyticsSnapshot?.retentionRate ?? null,

        churnPct: hasMrrSnapshots
          ? latestChurnPct
          : latestAnalyticsSnapshot?.predictedChurnRate ?? latestChurnPct,
      },

      // *Trend money values are MAJOR units (the main dashboard formats them
      // as-is).
      totalMrrTrend: demoDashboard
        ? {
          current: demoDashboard.kpis.totalMrrCurrent,
          previous: demoDashboard.kpis.totalMrrPrevious,
        }
        : {
          current: hasMrrSnapshots
            ? totalMrr
            : latestAnalyticsSnapshot?.totalMrr ?? totalMrr,

          previous:
            previousTotalMrr,
        },

      mrrProtected: demoDashboard
        ? {
          current: demoDashboard.kpis.mrrProtectedCurrent,
          previous: demoDashboard.kpis.mrrProtectedPrevious,
        }
        : {
          current:
            currentMonthProtectedMrr,

          previous:
            previousMonthProtectedMrr,
        },

      mrrAtRiskTrend: demoDashboard
        ? {
          current: demoDashboard.kpis.mrrAtRiskCurrent,
          previous: demoDashboard.kpis.mrrAtRiskPrevious,
        }
        : {
          current:
            mrrAtRisk ||
            currentMrrAtRiskFromSnapshots,

          previous:
            previousMrrAtRiskFromSnapshots,
        },

      churnProxyTrend: demoDashboard
        ? {
          current: demoDashboard.kpis.churnProxyCurrent,
          previous: demoDashboard.kpis.churnProxyPrevious,
        }
        : {
          current:
            latestAnalyticsSnapshot
              ?.predictedChurnRate ??
            latestChurnPct ??
            0,

          previous:
            previousChurnPct ?? 0,
        },

      accountsFlaggedTrend: demoStory ? {
        current: demoStory.atRisk.length,
        previous: demoStory.atRisk.length + 1,
      } : {
        current:
          latestAnalyticsSnapshot
            ?.atRiskAccounts ??
          currentFlaggedAccounts.length,

        previous:
          previousFlaggedAccounts.length,
      },

      mrrProtectedChart: demoDashboard
        ? {
          months: months.map(monthLabel),
          values: demoDashboard.mrrProtectedValues,
        }
        : liveMrrProtectedChart,

      churnTrend: demoDashboard
        ? {
          months: months.map(monthLabel),
          values: demoDashboard.churnPct,
          unavailable: false,
        }
        : {
          months: months.map(
            monthLabel
          ),

          values:
            liveChurnValues,

          unavailable: false,
        },

      insights: demoStory
        ? [
          {
            title: "Highest risk driver",
            text: "Failed payments are the biggest risk: CedarWorks and Kite Labs.",
            kind: "billing",
            accountIds: demoStory.failedPayments.map((a) => a.id),
          },
          {
            title: "Usage drop",
            text: "Usage has fallen at NovaPay and BrightDesk.",
            kind: "usage",
            accountIds: ["demo-nova-pay", "demo-brightdesk"],
          },
          {
            title: "Quick win",
            text: "Orbit CRM has an open support issue; resolving it is the fastest save.",
            kind: "support",
            accountIds: ["demo-orbit-crm"],
          },
        ]
        : persistedInsights,

      executiveSummary:
        persistedExecutiveSummary,

      businessNarrative:
        persistedBusinessNarrative,

      riskAccounts: demoDashboard
        ? demoDashboard.riskAccounts
        : liveRiskAccounts,

      opportunities: isDemo
        ? demoOpportunities
        : liveOpportunities,

      customerMix: isDemo
        ? customerMixDemo
        : customerMixLive,

      activeUsers: isDemo
        ? undefined
        : liveActiveUsers,

      activitySummary: {
        windowLabel:
          "Last 30 days",

        newSubscriptions,

        newTrials,

        reactivations,

        failedSubscriptions,
      },

      history: isDemo
        ? demoHistory
        : liveHistory,
    };

    return NextResponse.json(response);
  } catch (e: any) {
      const paymentRequired = paymentRequiredFromError(e);
      if (paymentRequired) return paymentRequired;

    console.error("GET /api/dashboard/summary failed:", e);

    return NextResponse.json(
      { ok: false, error: "Failed to load dashboard summary" } satisfies DashboardSummary,
      { status: 500 }
    );
  }
}