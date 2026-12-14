"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { onAuthStateChanged, type User } from "firebase/auth";
import {
    AlertCircle,
    AlertTriangle,
    Check,
    Archive,
    CornerUpLeft,
    PanelLeftClose,
    PanelLeftOpen,
    PanelRightClose,
    PanelRightOpen,
    ArchiveRestore,
    Eye,
    Flag,
    Inbox as InboxIcon,
    MailOpen,
    MessageSquareReply,
    MousePointerClick,
    Search,
    Send,
    SquarePen,
    Star,
    Trash,
    Trash2,
    Undo2,
    UserPlus,
    X,
} from "lucide-react";
import { getFirebaseAuth } from "@/lib/firebase.client";
import {
    isValidEmail,
    needsReplyFor,
    splitQuotedReply,
    threadInFolder,
    type InboxAccount,
    type InboxFolder, type InboxMessageView, type InboxThread } from "@/lib/inbox";
import type { AccountBrief, AccountBriefRequest, ThreadRead, TriageRequest, ThreadRequest } from "@/lib/ai/claudeInbox";
import ClaudeMark from "../analytics/ClaudeMark";
import ReplyEditor, { type ReplyEditorHandle } from "./ReplyEditor";
import ComposeDialog, { type ComposeResult } from "./ComposeDialog";
import { useTheme } from "@/lib/theme";
import { darkenHtml } from "@/lib/darkColor.mjs";
import styles from "./inbox.module.css";

type InboxResponse = {
    source: "live" | "demo";
    threads: InboxThread[];
    setupRequired: boolean;
    sender?: { name: string; company: string };
    /** More, older emails exist than were loaded. */
    hasMore?: boolean;
};

/** Claude's sorting of a conversation that's waiting on a reply. */
type Priority = "urgent" | "soon" | "normal" | "low";
type Triage = { priority: Priority; topic: string; reason: string };

const PRIORITY_LABEL: Record<Priority, string> = {
    urgent: "Urgent",
    soon: "High",
    normal: "Medium",
    low: "Low",
};

/** Folders, plus "urgent", which comes from Claude's sorting. */
type Folder = InboxFolder | "urgent";

const FOLDERS: Array<{ key: Folder; label: string; Icon: typeof InboxIcon }> = [
    { key: "all", label: "All", Icon: InboxIcon },
    { key: "urgent", label: "Urgent", Icon: Flag },
    { key: "starred", label: "Starred", Icon: Star },
    { key: "needsReply", label: "Needs reply", Icon: MessageSquareReply },
    { key: "replied", label: "Replied", Icon: MailOpen },
    { key: "opened", label: "Opened", Icon: Eye },
    { key: "sent", label: "Sent, no reply", Icon: Send },
    { key: "failed", label: "Failed", Icon: AlertTriangle },
    { key: "archived", label: "Archived", Icon: Archive },
    { key: "bin", label: "Bin", Icon: Trash2 },
];

/** Cobrai's mark, shown on emails sent through Resend. */
function CobraiMark({ size = 13 }: { size?: number }) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src="/branding/cobrai-mark.png" alt="" width={size} height={size} style={{ objectFit: "contain" }} />;
}

function initials(name: string) {
    return name
        .split(/[\s@.]+/)
        // Only words that start with a letter or digit: "Sam (billing)" is "SB", not "S(".
        .map((part) => part.replace(/^[^\p{L}\p{N}]+/u, ""))
        .filter(Boolean)
        .slice(0, 2)
        .map((part) => part[0]?.toUpperCase())
        .join("");
}

function shortTime(iso: string) {
    const date = new Date(iso);
    const diffHours = (Date.now() - date.getTime()) / 3_600_000;
    if (diffHours < 24) return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    if (diffHours < 24 * 6) return date.toLocaleDateString("en-GB", { weekday: "short" });
    return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function longTime(iso: string) {
    return new Date(iso).toLocaleString("en-GB", {
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
    });
}

function relative(iso: string | null | undefined) {
    if (!iso) return "Never";
    const hours = (Date.now() - new Date(iso).getTime()) / 3_600_000;
    if (hours < 1) return "Just now";
    if (hours < 24) return `${Math.round(hours)}h ago`;
    const days = Math.round(hours / 24);
    return days === 1 ? "Yesterday" : `${days} days ago`;
}

/** Hours waiting, rounded into steps so Claude's cached sorting survives a refresh. */
function waitingBucket(iso: string) {
    const hours = (Date.now() - new Date(iso).getTime()) / 3_600_000;
    const steps = [1, 4, 12, 24, 48, 72, 168];
    return steps.find((step) => hours <= step) ?? 336;
}

function claudeAccount(account: InboxAccount | null | undefined) {
    if (!account) return null;
    return {
        mrr: Math.max(0, account.mrr),
        riskScore: Math.min(100, Math.max(0, account.riskScore)),
        plan: account.plan ? account.plan.slice(0, 60) : null,
        unpaid: Math.max(0, account.unpaid.amount),
        riskReasons: account.riskReasons.slice(0, 3).map((reason) => reason.slice(0, 160)),
    };
}

/** Urgency flag: a flag icon and the level, then the topic as a plain grey tag. */
function PriorityFlags({ triage, size = "md" }: { triage: Triage; size?: "sm" | "md" }) {
    return (
        <span className={`${styles.flags} ${size === "sm" ? styles.flagsSm : ""}`} title={triage.reason}>
            <span className={`${styles.flag} ${styles[`flag_${triage.priority}`]}`}>
                <Flag size={size === "sm" ? 10 : 11} strokeWidth={2} aria-hidden="true" />
                {PRIORITY_LABEL[triage.priority]}
            </span>
            <span className={`${styles.flagTopic} ${styles[`topic_${triage.topic}`] ?? ""}`}>{triage.topic}</span>
        </span>
    );
}

function riskTone(account: InboxAccount) {
    if (account.riskScore >= 70) return "bad";
    if (account.riskScore >= 40) return "warn";
    return "good";
}


/** Whether a conversation matches the search box text. */
function threadMatches(thread: InboxThread, query: string) {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return [thread.customerName, thread.counterpartEmail, thread.subject, thread.preview]
        .join(" ")
        .toLowerCase()
        .includes(q);
}

export default function InboxPage() {
    const router = useRouter();
    const [user, setUser] = useState<User | null>(null);
    const [data, setData] = useState<InboxResponse | null>(null);
    const [loadError, setLoadError] = useState("");
    const [folder, setFolder] = useState<Folder>("all");
    // Claude: urgency for conversations waiting on a reply, summaries and the reply writer.
    const [triage, setTriage] = useState<Record<string, Triage>>({});
    const [reads, setReads] = useState<Record<string, { loading: boolean; read?: ThreadRead; error?: string }>>({});
    const [writer, setWriter] = useState({ key: "", instruction: "", busy: false, error: "" });
    const [briefs, setBriefs] = useState<Record<string, { loading: boolean; brief?: AccountBrief; error?: string }>>({});
    // The right-hand panel: account details, or Claude (summary, reply writer, account brief).
    const [panelTab, setPanelTab] = useState<"account" | "claude">("account");
    const [query, setQuery] = useState("");
    const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
    // Messages whose quoted history ("On Mon, Sam wrote: …") is shown.
    const [showQuoted, setShowQuoted] = useState<Set<string>>(() => new Set());
    const [selectedKey, setSelectedKey] = useState<string | null>(null);
    // The draft belongs to one conversation, so switching threads starts fresh.
    const [draftState, setDraftState] = useState({ key: "", text: "", html: "" });
    const [sending, setSending] = useState(false);
    const [retrying, setRetrying] = useState<string | null>(null);
    // A notice belongs to the conversation it is about, so it doesn't follow you to another one.
    const [notice, setNotice] = useState<{ key: string; tone: "ok" | "warn" | "error"; text: string } | null>(null);
    const { theme } = useTheme();
    // On narrower windows the account panel covers part of the email, so it
    // starts closed there (matches the 1280px breakpoint in inbox.module.css).
    const [showAccount, setShowAccount] = useState(
        () => typeof window === "undefined" || window.matchMedia("(min-width: 1281px)").matches
    );
    // Remember whether the folders column was folded (same approach as the main sidebar).
    const [foldersFolded, setFoldersFolded] = useState(() => {
        if (typeof window === "undefined") return false;
        try {
            return window.localStorage.getItem("cobrai.inbox.foldersFolded") === "1";
        } catch {
            return false;
        }
    });

    function toggleFolders() {
        setFoldersFolded((current) => {
            const next = !current;
            try {
                localStorage.setItem("cobrai.inbox.foldersFolded", next ? "1" : "0");
            } catch {
                // Ignore storage errors.
            }
            return next;
        });
    }
    const replyRef = useRef<ReplyEditorHandle>(null);

    useEffect(() => onAuthStateChanged(getFirebaseAuth(), setUser), []);

    // How many pages of email to load ("Load older emails" adds one).
    const [pages, setPages] = useState(1);
    const [loadingOlder, setLoadingOlder] = useState(false);
    // Bumped to load the inbox again now, e.g. after composing a new email.
    const [reloadTick, setReloadTick] = useState(0);
    const [composing, setComposing] = useState(false);
    const [addingAccount, setAddingAccount] = useState<string | null>(null);

    useEffect(() => {
        if (!user) return;
        let cancelled = false;
        let loading = false;

        async function load(background: boolean) {
            if (loading) return;
            loading = true;
            try {
                const token = await user!.getIdToken();
                const res = await fetch(`/api/inbox?pages=${pages}`, {
                    cache: "no-store",
                    headers: { Authorization: `Bearer ${token}` },
                });
                const json = (await res.json().catch(() => null)) as (InboxResponse & { error?: string }) | null;
                if (cancelled) return;
                if (!res.ok || !json?.threads) throw new Error(json?.error || "Could not load the inbox.");
                // Demo threads never change on the server; refreshing would undo demo replies.
                if (background && json.source === "demo") return;
                setData(json);
                setLoadError("");
            } catch (error) {
                // A failed background refresh keeps what's on screen.
                if (!cancelled && !background) {
                    setLoadError(error instanceof Error ? error.message : "Could not load the inbox.");
                }
            } finally {
                loading = false;
                if (!cancelled) setLoadingOlder(false);
            }
        }

        void load(false);

        // New replies show up without a reload: every 30 seconds while the tab
        // is visible, and as soon as you come back to it.
        const timer = window.setInterval(() => {
            if (document.visibilityState === "visible") void load(true);
        }, 30_000);
        const onVisible = () => {
            if (document.visibilityState === "visible") void load(true);
        };
        document.addEventListener("visibilitychange", onVisible);

        return () => {
            cancelled = true;
            window.clearInterval(timer);
            document.removeEventListener("visibilitychange", onVisible);
        };
    }, [user, pages, reloadTick]);

    const threads = useMemo(() => data?.threads ?? [], [data]);

    const inFolder = useCallback(
        (thread: InboxThread, key: Folder) =>
            key === "urgent"
                ? !thread.archived && !thread.deleted && thread.needsReply && triage[thread.key]?.priority === "urgent"
                : threadInFolder(thread, key),
        [triage]
    );

    async function callClaude<T>(body: object): Promise<T> {
        if (!user) throw new Error("Sign in again to use Claude.");
        const token = await user.getIdToken();
        const res = await fetch("/api/inbox/ai", {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify(body),
        });
        const json = (await res.json().catch(() => null)) as { result?: T; error?: string } | null;
        if (!res.ok || !json?.result) throw new Error(json?.error || "Claude couldn't do that right now.");
        return json.result;
    }

    /** What Claude sees of one conversation: newest 12 emails, quoted history removed. */
    function threadInput(thread: InboxThread): ThreadRequest {
        return {
            currency: "GBP",
            customer: thread.customerName.slice(0, 120),
            subject: thread.subject.slice(0, 200),
            senderName: (data?.sender?.name || "Customer Success").slice(0, 80),
            companyName: (data?.sender?.company || "our team").slice(0, 120),
            account: claudeAccount(thread.account),
            messages: thread.messages.slice(-12).map((message) => ({
                from: message.direction === "inbound" ? ("customer" as const) : ("us" as const),
                at: message.createdAt.slice(0, 10),
                text: splitQuotedReply(message.bodyText).body.slice(0, 3000),
            })),
        };
    }

    // Claude sorts conversations waiting on a reply. One call covers the list,
    // and it's cached on the server until a conversation changes.
    const triageInput = useMemo<TriageRequest | null>(() => {
        const waiting = threads
            .filter((thread) => thread.needsReply && !thread.archived && !thread.deleted)
            .slice(0, 25)
            .map((thread) => {
                const last = [...thread.messages].reverse().find((message) => message.direction === "inbound");
                return {
                    key: thread.key.slice(0, 500),
                    customer: thread.customerName.slice(0, 120),
                    subject: thread.subject.slice(0, 200),
                    lastMessage: splitQuotedReply(last?.bodyText ?? "").body.slice(0, 1500),
                    hoursWaiting: waitingBucket(last?.createdAt ?? thread.lastAt),
                    account: claudeAccount(thread.account),
                };
            });
        return waiting.length ? { currency: "GBP", threads: waiting } : null;
    }, [threads]);
    const triageKey = triageInput ? JSON.stringify(triageInput) : "";

    useEffect(() => {
        if (!user || !triageKey) return;
        let cancelled = false;
        (async () => {
            try {
                const token = await user.getIdToken();
                const res = await fetch("/api/inbox/ai", {
                    method: "POST",
                    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "triage", input: JSON.parse(triageKey) }),
                });
                const json = (await res.json().catch(() => null)) as
                    | { result?: { threads: Array<Triage & { key: string }> } }
                    | null;
                if (cancelled || !res.ok || !json?.result) return; // No Claude: the inbox works as before.
                setTriage(Object.fromEntries(json.result.threads.map(({ key, ...rest }) => [key, rest])));
            } catch {
                // Sorting is a bonus; the inbox works without it.
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [user, triageKey]);

    async function summarise(thread: InboxThread) {
        setReads((current) => ({ ...current, [thread.key]: { loading: true } }));
        try {
            const read = await callClaude<ThreadRead>({ action: "summary", input: threadInput(thread) });
            setReads((current) => ({ ...current, [thread.key]: { loading: false, read } }));
        } catch (error) {
            setReads((current) => ({
                ...current,
                [thread.key]: { loading: false, error: error instanceof Error ? error.message : "Claude couldn't summarise this." },
            }));
        }
    }

    /** What Claude sees about the account behind a conversation. */
    function accountInput(thread: InboxThread): AccountBriefRequest | null {
        const account = thread.account;
        if (!account) return null;
        const days = (iso: string | null) =>
            iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)) : null;
        const last = [...thread.messages].reverse().find((message) => message.direction === "inbound");
        return {
            currency: "GBP",
            customer: account.name.slice(0, 120),
            account: {
                status: (account.status || "Active").slice(0, 40),
                plan: account.plan ? account.plan.slice(0, 60) : null,
                seats: Math.max(0, Math.round(account.seats)),
                mrr: Math.max(0, account.mrr),
                riskScore: Math.min(100, Math.max(0, account.riskScore)),
                previousRiskScore:
                    account.previousRiskScore == null ? null : Math.min(100, Math.max(0, account.previousRiskScore)),
                daysSinceActive: days(account.lastActiveAt),
                activeDays30d: account.activeDays30d == null ? null : Math.min(30, Math.max(0, account.activeDays30d)),
                monthsAsCustomer: Math.floor((days(account.customerSince) ?? 0) / 30),
                unpaid: { count: account.unpaid.count, amount: Math.max(0, account.unpaid.amount) },
                riskReasons: account.riskReasons.slice(0, 3).map((reason) => reason.slice(0, 160)),
                recentOutreach: account.recentActions.slice(0, 3).map((action) => ({
                    title: action.title.slice(0, 120),
                    daysAgo: days(action.at) ?? 0,
                    result: action.status === "failed" ? "failed" : action.replied ? "replied" : action.opened ? "opened" : "no response",
                })),
            },
            latestFromCustomer: last ? splitQuotedReply(last.bodyText).body.slice(0, 1500) : null,
        };
    }

    async function briefMe(thread: InboxThread) {
        const input = accountInput(thread);
        const key = thread.customerId ?? thread.key;
        if (!input) return;
        setBriefs((current) => ({ ...current, [key]: { loading: true } }));
        try {
            const brief = await callClaude<AccountBrief>({ action: "account", input });
            setBriefs((current) => ({ ...current, [key]: { loading: false, brief } }));
        } catch (error) {
            setBriefs((current) => ({
                ...current,
                [key]: { loading: false, error: error instanceof Error ? error.message : "Claude couldn't brief you on this account." },
            }));
        }
    }

    /** The Claude tab in the right-hand panel. */
    function renderClaudeTab(thread: InboxThread) {
        const sorted = thread.needsReply ? triage[thread.key] : undefined;
        const read = reads[thread.key];
        const brief = briefs[thread.customerId ?? thread.key];
        const writing = writer.busy && writer.key === thread.key;
        return (
            <div className={styles.claudePanel}>
                <section className={styles.claudeSection}>
                    <div className={styles.claudeSectionHead}>
                        <h3>Conversation</h3>
                        {!read?.read ? (
                            <button
                                type="button"
                                className={styles.claudeButton}
                                onClick={() => void summarise(thread)}
                                disabled={read?.loading}
                            >
                                {read?.loading ? "Reading…" : "Summarise"}
                            </button>
                        ) : null}
                    </div>
                    {sorted ? (
                        <div className={styles.claudeFlagLine}>
                            <PriorityFlags triage={sorted} size="sm" />
                        </div>
                    ) : null}
                    {sorted && !read?.read ? <p className={styles.claudeReason}>{sorted.reason}</p> : null}
                    {!sorted && !read?.read && !read?.loading && !read?.error ? (
                        <p className={styles.claudeHint}>Get a short summary, what they want and a next step.</p>
                    ) : null}
                    {read?.error ? <p className={styles.claudeError}>{read.error}</p> : null}
                    {read?.read ? (
                        <>
                            <p className={styles.claudeSummary}>{read.read.summary}</p>
                            <dl className={styles.claudeFacts}>
                                <div>
                                    <dt>They want</dt>
                                    <dd>{read.read.customerWants}</dd>
                                </div>
                                <div>
                                    <dt>Mood</dt>
                                    <dd>
                                        <span className={`${styles.mood} ${styles[`mood_${read.read.mood}`]}`}>{read.read.mood}</span>
                                    </dd>
                                </div>
                                <div>
                                    <dt>Next step</dt>
                                    <dd>{read.read.nextStep}</dd>
                                </div>
                            </dl>
                        </>
                    ) : null}
                </section>

                <section className={styles.claudeSection}>
                    <div className={styles.claudeSectionHead}>
                        <h3>Write a reply</h3>
                    </div>
                    <textarea
                        className={styles.claudeInput}
                        rows={3}
                        value={writer.key === thread.key ? writer.instruction : ""}
                        onChange={(event) =>
                            setWriter({ key: thread.key, instruction: event.target.value.slice(0, 500), busy: false, error: "" })
                        }
                        onKeyDown={(event) => {
                            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                                event.preventDefault();
                                void writeWithClaude(thread);
                            }
                        }}
                        placeholder="What should it say? (optional) e.g. offer a call on Wednesday"
                        aria-label="Instructions for Claude"
                        disabled={writing}
                    />
                    <div className={styles.claudeRow}>
                        <span className={styles.claudeHint}>Goes into the reply box for you to edit.</span>
                        <button
                            type="button"
                            className={styles.claudeButtonDark}
                            onClick={() => void writeWithClaude(thread)}
                            disabled={writing}
                        >
                            {writing ? "Writing…" : draft.text ? "Rewrite" : "Write reply"}
                        </button>
                    </div>
                    {writer.error && writer.key === thread.key ? <p className={styles.claudeError}>{writer.error}</p> : null}
                </section>

                <section className={styles.claudeSection}>
                    <div className={styles.claudeSectionHead}>
                        <h3>About this account</h3>
                        {thread.account && !brief?.brief ? (
                            <button
                                type="button"
                                className={styles.claudeButton}
                                onClick={() => void briefMe(thread)}
                                disabled={brief?.loading}
                            >
                                {brief?.loading ? "Reading…" : "Brief me"}
                            </button>
                        ) : null}
                    </div>
                    {!thread.account ? (
                        <p className={styles.claudeHint}>
                            This email address doesn&apos;t match a customer in Cobrai, so there&apos;s no account to brief you on.
                        </p>
                    ) : null}
                    {thread.account && !brief?.brief && !brief?.loading && !brief?.error ? (
                        <p className={styles.claudeHint}>How the account is doing, what to watch out for and where the opportunity is.</p>
                    ) : null}
                    {brief?.error ? <p className={styles.claudeError}>{brief.error}</p> : null}
                    {brief?.brief ? (
                        <>
                            <p className={styles.claudeHeadline}>{brief.brief.headline}</p>
                            <p className={styles.claudeSummary}>{brief.brief.situation}</p>
                            <dl className={styles.claudeFacts}>
                                <div>
                                    <dt>Watch out</dt>
                                    <dd>{brief.brief.watchOut}</dd>
                                </div>
                                <div>
                                    <dt>Opportunity</dt>
                                    <dd>{brief.brief.opportunity}</dd>
                                </div>
                            </dl>
                        </>
                    ) : null}
                </section>
            </div>
        );
    }

    async function writeWithClaude(thread: InboxThread) {
        const typed = writer.key === thread.key ? writer.instruction.trim() : "";
        // With a draft but no instruction, Claude improves the draft.
        const instruction =
            typed || (draft.text ? `Improve my draft, keeping what I meant: ${draft.text}`.slice(0, 500) : "");
        setWriter({ key: thread.key, instruction: typed, busy: true, error: "" });
        try {
            const result = await callClaude<{ body: string }>({
                action: "draft",
                input: threadInput(thread),
                ...(instruction ? { instruction } : {}),
            });
            replyRef.current?.setText(result.body);
            setWriter({ key: thread.key, instruction: "", busy: false, error: "" });
        } catch (error) {
            setWriter({
                key: thread.key,
                instruction: typed,
                busy: false,
                error: error instanceof Error ? error.message : "Claude couldn't write this reply.",
            });
        }
    }

    const counts = useMemo(() => {
        const result = {} as Record<Folder, number>;
        for (const item of FOLDERS) result[item.key] = threads.filter((t) => inFolder(t, item.key)).length;
        return result;
    }, [threads, inFolder]);

    const visible = useMemo(
        () => threads.filter((thread) => inFolder(thread, folder) && threadMatches(thread, query)),
        [threads, folder, query, inFolder]
    );

    const selected = threads.find((thread) => thread.key === selectedKey) ?? visible[0] ?? null;
    const draft = draftState.key === selected?.key ? draftState : { key: "", text: "", html: "" };
    const messagesRef = useRef<HTMLDivElement>(null);
    const selectedKeyNow = selected?.key;
    const messageCount = selected?.messages.length ?? 0;

    // Open each conversation at its newest message.
    useEffect(() => {
        const el = messagesRef.current;
        const emails = el?.querySelectorAll("article");
        const last = emails?.[emails.length - 1] as HTMLElement | undefined;
        if (el && last) el.scrollTop = Math.max(0, last.offsetTop - 16);
    }, [selectedKeyNow, messageCount]);

    function updateThread(key: string, change: (thread: InboxThread) => InboxThread) {
        setData((current) =>
            current ? { ...current, threads: current.threads.map((t) => (t.key === key ? change(t) : t)) } : current
        );
    }

    /** Returns an error message if the change couldn't be saved. */
    async function threadAction(
        thread: InboxThread,
        action: "read" | "archive" | "unarchive" | "star" | "unstar" | "delete" | "restore" | "purge"
    ): Promise<string | null> {
        if (data?.source !== "live" || !user) return null;
        try {
            const token = await user.getIdToken();
            const res = await fetch("/api/inbox/thread", {
                method: "POST",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ threadKey: thread.key, action }),
            });
            if (res.ok) return null;
            const json = (await res.json().catch(() => null)) as { error?: string } | null;
            return json?.error || "Could not save that change.";
        } catch {
            return "Could not save that change.";
        }
    }

    async function toggleStar(thread: InboxThread) {
        const starred = !thread.starred;
        updateThread(thread.key, (t) => ({ ...t, starred }));
        const error = await threadAction(thread, starred ? "star" : "unstar");
        if (error) {
            updateThread(thread.key, (t) => ({ ...t, starred: !starred }));
            setNotice({ key: thread.key, tone: "error", text: error });
        }
    }

    function openThread(thread: InboxThread) {
        setSelectedKey(thread.key);
        setNotice(null);
    }

    // Mark the conversation on screen read, including the one opened for you
    // when the page loads or you change folder, not only one you click.
    const selectedUnread = selected?.unread ?? 0;
    useEffect(() => {
        if (!selected || selectedUnread === 0) return;
        updateThread(selected.key, (t) => ({
            ...t,
            unread: 0,
            messages: t.messages.map((m) => ({ ...m, read: true })),
        }));
        void threadAction(selected, "read");
        // Only when another conversation is shown or new mail arrives in it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedKeyNow, selectedUnread]);

    async function toggleArchive(thread: InboxThread) {
        const archive = !thread.archived;
        // Keep it open, so it doesn't vanish mid-click when it leaves this folder.
        setSelectedKey(thread.key);
        updateThread(thread.key, (t) => ({ ...t, archived: archive }));
        setNotice({ key: thread.key, tone: "ok", text: archive ? "Conversation archived." : "Moved back to the inbox." });
        const error = await threadAction(thread, archive ? "archive" : "unarchive");
        if (error) {
            updateThread(thread.key, (t) => ({ ...t, archived: !archive }));
            setNotice({ key: thread.key, tone: "error", text: error });
        }
    }

    async function toggleBin(thread: InboxThread) {
        const remove = !thread.deleted;
        // Keep it open, so it doesn't vanish mid-click when it leaves this folder.
        setSelectedKey(thread.key);
        updateThread(thread.key, (t) => ({ ...t, deleted: remove }));
        setNotice({
            key: thread.key,
            tone: "ok",
            text: remove ? "Moved to the Bin. Restore it from the Bin mailbox." : "Restored from the Bin.",
        });
        const error = await threadAction(thread, remove ? "delete" : "restore");
        if (error) {
            updateThread(thread.key, (t) => ({ ...t, deleted: !remove }));
            setNotice({ key: thread.key, tone: "error", text: error });
        }
    }

    /** Erase a conversation in the Bin. Retention emails still count in Outcomes. */
    async function deleteForever(thread: InboxThread) {
        if (
            !window.confirm(
                "Delete this conversation forever? Its emails are removed from the Inbox and can't be restored. Retention emails still count in Outcomes."
            )
        ) {
            return;
        }
        const error = await threadAction(thread, "purge");
        if (error) {
            setNotice({ key: thread.key, tone: "error", text: error });
            return;
        }
        setSelectedKey(null);
        setNotice(null);
        setData((current) =>
            current ? { ...current, threads: current.threads.filter((t) => t.key !== thread.key) } : current
        );
    }

    /** Send a reply that failed or was only saved, as it was written. */
    async function retryReply(thread: InboxThread, failed: InboxMessageView) {
        if (!user || retrying) return;
        setRetrying(failed.id);
        try {
            const token = await user.getIdToken();
            const res = await fetch("/api/inbox/reply", {
                method: "POST",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ retryMessageId: failed.id }),
            });
            const json = (await res.json().catch(() => null)) as {
                status?: string;
                notice?: string | null;
                error?: string;
                message?: InboxMessageView;
            } | null;
            if (!res.ok && !json?.message) throw new Error(json?.error || "Could not send the reply.");

            const updated = json?.message;
            if (updated) {
                updateThread(thread.key, (t) => {
                    const messages = t.messages
                        .map((m) => (m.id === updated.id ? updated : m))
                        .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
                    return {
                        ...t,
                        messages,
                        needsReply: needsReplyFor(messages),
                        failed: messages.some((m) => m.status === "failed"),
                        lastAt: messages[messages.length - 1].createdAt,
                    };
                });
            }
            setNotice(
                json?.status === "sent"
                    ? { key: thread.key, tone: "ok", text: "Reply sent." }
                    : {
                        key: thread.key,
                        tone: json?.status === "failed" ? "error" : "warn",
                        text: json?.notice || "Still not sent.",
                    }
            );
        } catch (error) {
            setNotice({ key: thread.key, tone: "error", text: error instanceof Error ? error.message : "Could not send the reply." });
        } finally {
            setRetrying(null);
        }
    }

    async function sendReply() {
        if (!selected || !draft.text || sending) return;
        // Stay on this conversation after replying, even if the reply moves it
        // out of the mailbox being shown (e.g. "Needs reply").
        const threadKey = selected.key;
        setSelectedKey(threadKey);

        if (data?.source === "demo") {
            const message: InboxMessageView = {
                id: `local-${Date.now()}`,
                direction: "outbound",
                source: "inbox",
                fromEmail: "you",
                fromName: "You",
                toEmail: selected.counterpartEmail,
                subject: `Re: ${selected.subject}`,
                bodyText: draft.text,
                bodyHtml: draft.html || null,
                createdAt: new Date().toISOString(),
                status: "not_sent",
                read: true,
            };
            updateThread(selected.key, (t) => ({
                ...t,
                messages: [...t.messages, message],
                needsReply: false,
                lastAt: message.createdAt,
                preview: message.bodyText.slice(0, 140),
            }));
            replyRef.current?.clear();
            setNotice({ key: threadKey, tone: "warn", text: "Demo data: the reply was added here but not sent." });
            return;
        }

        if (!user) return;
        setSending(true);
        setNotice(null);

        try {
            const token = await user.getIdToken();
            const lastInbound = [...selected.messages].reverse().find((m) => m.direction === "inbound");
            const res = await fetch("/api/inbox/reply", {
                method: "POST",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({
                    to: selected.counterpartEmail,
                    subject: selected.subject,
                    threadKey: selected.key,
                    body: draft.text,
                    html: draft.html || null,
                    // Our id for the message; the server looks up its email Message-ID.
                    replyToMessageId: lastInbound?.source === "inbox" ? lastInbound.id : null,
                }),
            });
            const json = (await res.json().catch(() => null)) as {
                ok?: boolean;
                status?: string;
                notice?: string | null;
                error?: string;
                message?: InboxMessageView;
            } | null;

            if (!res.ok && !json?.message) throw new Error(json?.error || "Could not send the reply.");

            if (json?.message) {
                const message = json.message;
                updateThread(selected.key, (t) => ({
                    ...t,
                    messages: [...t.messages, message],
                    // Only a reply that went out answers the customer.
                    needsReply: needsReplyFor([...t.messages, message]),
                    failed: t.failed || message.status === "failed",
                    lastAt: message.createdAt,
                    preview: message.bodyText.slice(0, 140),
                }));
            }

            replyRef.current?.clear();
            setNotice(
                json?.status === "sent"
                    ? { key: threadKey, tone: "ok", text: "Reply sent." }
                    : {
                        key: threadKey,
                        tone: json?.status === "failed" ? "error" : "warn",
                        text: json?.notice || "Reply saved but not sent.",
                    }
            );
        } catch (error) {
            setNotice({ key: threadKey, tone: "error", text: error instanceof Error ? error.message : "Could not send the reply." });
        } finally {
            setSending(false);
        }
    }

    function onComposed(result: ComposeResult) {
        setComposing(false);
        setFolder("all");
        setQuery("");
        setSelectedKey(result.threadKey);
        const added = result.account ? ` ${result.account.name} is in your Accounts.` : "";
        setNotice(
            result.status === "sent"
                ? { key: result.threadKey, tone: "ok", text: `Email sent.${added}` }
                : {
                    key: result.threadKey,
                    tone: "error",
                    text: `${result.notice || "The email couldn't be sent."} Use Send again to retry.${added}`,
                }
        );
        setReloadTick((tick) => tick + 1);
    }

    /** "Add to accounts": makes the person in this conversation an account. */
    async function addToAccounts(thread: InboxThread) {
        if (!user || addingAccount) return;
        setAddingAccount(thread.key);
        try {
            const contact = [...thread.messages]
                .reverse()
                .find((m) => m.direction === "inbound" && m.fromEmail.toLowerCase() === thread.counterpartEmail.toLowerCase());
            const token = await user.getIdToken();
            const res = await fetch("/api/inbox/contact", {
                method: "POST",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({ email: thread.counterpartEmail, name: contact?.fromName || null }),
            });
            const json = (await res.json().catch(() => null)) as { account?: { name: string }; error?: string } | null;
            if (!res.ok || !json?.account) throw new Error(json?.error || "Could not add this to your accounts.");
            setNotice({ key: thread.key, tone: "ok", text: `${json.account.name} is in your Accounts.` });
            setReloadTick((tick) => tick + 1);
        } catch (error) {
            setNotice({
                key: thread.key,
                tone: "error",
                text: error instanceof Error ? error.message : "Could not add this to your accounts.",
            });
        } finally {
            setAddingAccount(null);
        }
    }

    return (
        <main className={styles.page}>
            <header className={styles.header}>
                <div>
                    <h1 className={styles.title}>Inbox</h1>
                    <p className={styles.subtitle}>Retention emails you&apos;ve sent and the replies customers send back.</p>
                </div>
                <div className={styles.headerActions}>
                    {data?.source === "demo" ? <span className={styles.demoBadge}>Demo data</span> : null}
                    {data?.source === "live" && user ? (
                        <button type="button" className={styles.buttonPrimary} onClick={() => setComposing(true)}>
                            <SquarePen size={14} strokeWidth={1.8} aria-hidden="true" />
                            Compose
                        </button>
                    ) : null}
                </div>
            </header>

            {composing && user ? (
                <ComposeDialog
                    getToken={() => user.getIdToken()}
                    onClose={() => setComposing(false)}
                    onSent={onComposed}
                />
            ) : null}

            {data?.setupRequired ? (
                <div className={styles.banner} role="status">
                    Showing sent emails only: replies can&apos;t be shown on this workspace yet. Please contact
                    support so we can turn them on.
                </div>
            ) : null}

            {loadError ? <div className={styles.error} role="alert">{loadError}</div> : null}

            <div
                className={`${styles.shell} ${selected && showAccount ? styles.shellWithPanel : ""} ${foldersFolded ? styles.shellFolded : ""}`}
            >
                {/* Folders */}
                <nav className={styles.folders} aria-label="Inbox folders">
                    <div className={styles.foldersTop}>
                        <span>Mailboxes</span>
                        <button
                            type="button"
                            className={styles.foldToggle}
                            onClick={toggleFolders}
                            aria-expanded={!foldersFolded}
                            aria-label={foldersFolded ? "Expand folders" : "Collapse folders"}
                            title={foldersFolded ? "Expand folders" : "Collapse folders"}
                        >
                            {foldersFolded ? (
                                <PanelLeftOpen size={15} strokeWidth={1.8} aria-hidden="true" />
                            ) : (
                                <PanelLeftClose size={15} strokeWidth={1.8} aria-hidden="true" />
                            )}
                        </button>
                    </div>
                    {FOLDERS.map(({ key, label, Icon }) => (
                        <button
                            key={key}
                            type="button"
                            // Named even when only the icon shows (folded, or a mid-width window).
                            title={`${label}${counts[key] ? ` (${counts[key]})` : ""}`}
                            aria-label={`${label}${counts[key] ? ` (${counts[key]})` : ""}`}
                            className={`${styles.folder} ${folder === key ? styles.folderActive : ""}`}
                            aria-current={folder === key ? "true" : undefined}
                            onClick={() => {
                                setFolder(key);
                                setSelectedKey(null);
                            }}
                        >
                            <Icon size={15} strokeWidth={1.8} aria-hidden="true" />
                            <span>{label}</span>
                            {counts[key] ? <em>{counts[key]}</em> : null}
                        </button>
                    ))}

                </nav>

                {/* List */}
                <section className={styles.list} aria-label="Conversations">
                    <label className={styles.search}>
                        <Search size={14} strokeWidth={1.8} aria-hidden="true" />
                        <input
                            value={query}
                            onChange={(event) => {
                                const next = event.target.value;
                                setQuery(next);
                                // Like switching mailbox: if the open conversation
                                // doesn't match, show the first one that does.
                                const open = threads.find((t) => t.key === selectedKey);
                                if (open && !threadMatches(open, next)) setSelectedKey(null);
                            }}
                            placeholder="Search conversations"
                            aria-label="Search conversations"
                        />
                    </label>

                    <div className={styles.listScroll}>
                        {!data && !loadError ? <p className={styles.empty}>Loading…</p> : null}
                        {data && visible.length === 0 ? (
                            <p className={styles.empty}>
                                {threads.length === 0
                                    ? "No emails yet. Retention emails you send from Accounts show up here, with your customers' replies."
                                    : query.trim()
                                      ? `No conversations match “${query.trim()}”.`
                                      : "No conversations in this folder."}
                            </p>
                        ) : null}

                        {visible.map((thread) => (
                            <div key={thread.key} className={styles.rowWrap}>
                            <button
                                type="button"
                                className={`${styles.row} ${selected?.key === thread.key ? styles.rowActive : ""} ${thread.unread ? styles.rowUnread : ""}`}
                                onClick={() => openThread(thread)}
                            >
                                <span className={styles.avatarWrap}>
                                    <span className={styles.avatar} aria-hidden="true">{initials(thread.customerName)}</span>
                                </span>
                                <span className={styles.rowMain}>
                                    <span className={styles.rowTop}>
                                        <strong>{thread.customerName}</strong>
                                        <time>{shortTime(thread.lastAt)}</time>
                                    </span>
                                    <span className={styles.rowSubject}>{thread.subject}</span>
                                    <span className={styles.rowPreview}>{thread.preview}</span>
                                    <span className={styles.rowTags}>
                                        {thread.needsReply ? (
                                            triage[thread.key] ? (
                                                <PriorityFlags triage={triage[thread.key]} size="sm" />
                                            ) : (
                                                <span className={styles.tag}>
                                                    <CornerUpLeft size={10} strokeWidth={2} aria-hidden="true" />
                                                    Needs reply
                                                </span>
                                            )
                                        ) : null}
                                        {thread.failed ? (
                                            <span className={`${styles.tag} ${styles.tagFailed}`}>
                                                <AlertCircle size={10} strokeWidth={2} aria-hidden="true" />
                                                Failed
                                            </span>
                                        ) : null}
                                        {!thread.hasReply && thread.opened ? (
                                            <span className={styles.tag}>
                                                <Eye size={10} strokeWidth={2} aria-hidden="true" />
                                                Opened
                                            </span>
                                        ) : null}
                                    </span>
                                </span>
                                {thread.unread ? <span className={styles.unreadDot} aria-label="Unread" /> : null}
                            </button>
                            <button
                                type="button"
                                className={`${styles.rowStar} ${thread.starred ? styles.rowStarOn : ""}`}
                                onClick={() => void toggleStar(thread)}
                                aria-pressed={thread.starred}
                                aria-label={thread.starred ? `Unstar ${thread.customerName}` : `Star ${thread.customerName}`}
                                title={thread.starred ? "Unstar" : "Star"}
                            >
                                <Star size={14} strokeWidth={1.8} fill={thread.starred ? "currentColor" : "none"} aria-hidden="true" />
                            </button>
                            </div>
                        ))}

                        {data?.hasMore && !query.trim() ? (
                            <button
                                type="button"
                                className={styles.loadOlder}
                                onClick={() => {
                                    setLoadingOlder(true);
                                    setPages((n) => n + 1);
                                }}
                                disabled={loadingOlder}
                            >
                                {loadingOlder ? "Loading…" : "Load older emails"}
                            </button>
                        ) : null}
                    </div>
                </section>

                {/* Reader */}
                <section className={styles.reader} aria-label="Conversation">
                    {selected ? (
                        <>
                            <div className={styles.readerHead}>
                                <div className={styles.readerTitle}>
                                    <div className={styles.readerTitleRow}>
                                        <h2 title={selected.subject}>{selected.subject}</h2>
                                    </div>
                                    {/* Tags sit under the subject so it keeps its width. */}
                                    <div className={styles.readerMetaLine}>
                                        <span>
                                            {selected.messages.length} {selected.messages.length === 1 ? "email" : "emails"}
                                        </span>
                                        {selected.needsReply && triage[selected.key] ? (
                                            <PriorityFlags triage={triage[selected.key]} />
                                        ) : null}
                                    </div>
                                </div>
                                <div className={styles.readerActions}>
                                    <button
                                        type="button"
                                        className={`${styles.iconButton} ${selected.starred ? styles.iconButtonStarred : ""}`}
                                        onClick={() => void toggleStar(selected)}
                                        aria-pressed={selected.starred}
                                        aria-label={selected.starred ? "Unstar" : "Star"}
                                        title={selected.starred ? "Unstar" : "Star"}
                                    >
                                        <Star
                                            size={15}
                                            strokeWidth={1.8}
                                            fill={selected.starred ? "currentColor" : "none"}
                                            aria-hidden="true"
                                        />
                                    </button>
                                    <button
                                        type="button"
                                        className={styles.iconButton}
                                        onClick={() => replyRef.current?.focus()}
                                        aria-label="Reply"
                                        title="Reply"
                                    >
                                        <CornerUpLeft size={15} strokeWidth={1.8} aria-hidden="true" />
                                    </button>
                                    <button
                                        type="button"
                                        className={styles.iconButton}
                                        onClick={() => void toggleArchive(selected)}
                                        aria-label={selected.archived ? "Unarchive" : "Archive"}
                                        title={selected.archived ? "Unarchive" : "Archive"}
                                    >
                                        {selected.archived ? (
                                            <ArchiveRestore size={15} strokeWidth={1.8} aria-hidden="true" />
                                        ) : (
                                            <Archive size={15} strokeWidth={1.8} aria-hidden="true" />
                                        )}
                                    </button>
                                    <button
                                        type="button"
                                        className={styles.iconButton}
                                        onClick={() => void toggleBin(selected)}
                                        aria-label={selected.deleted ? "Restore from Bin" : "Delete"}
                                        title={selected.deleted ? "Restore from Bin" : "Delete"}
                                    >
                                        {selected.deleted ? (
                                            <Undo2 size={15} strokeWidth={1.8} aria-hidden="true" />
                                        ) : (
                                            <Trash2 size={15} strokeWidth={1.8} aria-hidden="true" />
                                        )}
                                    </button>
                                    {selected.deleted && data?.source === "live" ? (
                                        <button
                                            type="button"
                                            className={`${styles.iconButton} ${styles.iconButtonDanger}`}
                                            onClick={() => void deleteForever(selected)}
                                            aria-label="Delete forever"
                                            title="Delete forever"
                                        >
                                            <Trash size={15} strokeWidth={1.8} aria-hidden="true" />
                                        </button>
                                    ) : null}
                                    <button
                                        type="button"
                                        className={`${styles.iconButton} ${showAccount && panelTab === "claude" ? styles.iconButtonOn : ""}`}
                                        onClick={() => {
                                            setShowAccount(true);
                                            setPanelTab("claude");
                                        }}
                                        aria-label="Ask Claude"
                                        title="Ask Claude: summary, reply and account brief"
                                    >
                                        <ClaudeMark size={15} />
                                    </button>
                                    <button
                                        type="button"
                                        className={styles.iconButton}
                                        onClick={() => setShowAccount((v) => !v)}
                                        aria-pressed={showAccount}
                                        aria-label={showAccount ? "Hide account info" : "Show account info"}
                                        title={showAccount ? "Hide account info" : "Show account info"}
                                    >
                                        {showAccount ? (
                                            <PanelRightClose size={15} strokeWidth={1.8} aria-hidden="true" />
                                        ) : (
                                            <PanelRightOpen size={15} strokeWidth={1.8} aria-hidden="true" />
                                        )}
                                    </button>
                                </div>
                            </div>

                            <div className={styles.emails} ref={messagesRef}>
                                {selected.messages.map((message, index) => {
                                    const mine = message.direction === "outbound";
                                    const isLast = index === selected.messages.length - 1;
                                    const open = isLast || expanded.has(message.id);
                                    const name = message.fromName || message.fromEmail;

                                    return (
                                        <article key={message.id} className={`${styles.email} ${open ? "" : styles.emailCollapsed}`}>
                                            <header
                                                className={styles.emailHead}
                                                onClick={() => {
                                                    if (isLast) return;
                                                    setExpanded((current) => {
                                                        const next = new Set(current);
                                                        if (next.has(message.id)) next.delete(message.id);
                                                        else next.add(message.id);
                                                        return next;
                                                    });
                                                }}
                                                role={isLast ? undefined : "button"}
                                                tabIndex={isLast ? undefined : 0}
                                                aria-expanded={isLast ? undefined : open}
                                                onKeyDown={(event) => {
                                                    if (!isLast && (event.key === "Enter" || event.key === " ")) {
                                                        event.preventDefault();
                                                        (event.currentTarget as HTMLElement).click();
                                                    }
                                                }}
                                            >
                                                <span className={`${styles.avatar} ${mine ? styles.avatarMine : ""}`} aria-hidden="true">
                                                    {initials(name)}
                                                </span>
                                                <div className={styles.emailFrom}>
                                                    <div>
                                                        <strong>{name}</strong>
                                                        {message.fromName && isValidEmail(message.fromEmail) ? (
                                                            <span>&lt;{message.fromEmail}&gt;</span>
                                                        ) : null}
                                                    </div>
                                                    {open ? (
                                                        <span className={styles.emailTo}>to {message.toEmail}</span>
                                                    ) : (
                                                        <span className={styles.emailSnippet}>
                                                            {splitQuotedReply(message.bodyText).body.replace(/\s+/g, " ").slice(0, 120)}
                                                        </span>
                                                    )}
                                                </div>
                                                <div className={styles.emailWhen}>
                                                    {mine && message.status !== "failed" && message.status !== "not_sent" ? (
                                                        <span className={styles.emailTag}>
                                                            <CobraiMark size={11} />
                                                            Sent via Resend
                                                        </span>
                                                    ) : null}
                                                    <time dateTime={message.createdAt}>{longTime(message.createdAt)}</time>
                                                </div>
                                            </header>

                                            {open ? (
                                                <>
                                                    {message.bodyHtml ? (
                                                        <div
                                                            className={`${styles.emailBody} ${styles.emailBodyHtml}`}
                                                            // Cleaned on the server (sanitizeEmailHtml) before it is stored.
                                                            dangerouslySetInnerHTML={{
                                                                __html: theme === "dark" ? darkenHtml(message.bodyHtml) : message.bodyHtml,
                                                            }}
                                                        />
                                                    ) : (() => {
                                                        const { body, quoted } = splitQuotedReply(message.bodyText);
                                                        const quotedOpen = showQuoted.has(message.id);
                                                        return (
                                                            <div className={styles.emailBody}>
                                                                {body}
                                                                {quoted ? (
                                                                    <>
                                                                        <button
                                                                            type="button"
                                                                            className={styles.quotedToggle}
                                                                            aria-expanded={quotedOpen}
                                                                            title={quotedOpen ? "Hide quoted text" : "Show quoted text"}
                                                                            onClick={() =>
                                                                                setShowQuoted((current) => {
                                                                                    const next = new Set(current);
                                                                                    if (next.has(message.id)) next.delete(message.id);
                                                                                    else next.add(message.id);
                                                                                    return next;
                                                                                })
                                                                            }
                                                                        >
                                                                            {quotedOpen ? "Hide quoted text" : "•••"}
                                                                        </button>
                                                                        {quotedOpen ? <div className={styles.quoted}>{quoted}</div> : null}
                                                                    </>
                                                                ) : null}
                                                            </div>
                                                        );
                                                    })()}
                                                    {mine &&
                                                    (message.openedAt ||
                                                        message.clickedAt ||
                                                        message.delivery === "delivered" ||
                                                        message.status === "failed" ||
                                                        message.status === "not_sent") ? (
                                                        <footer className={styles.meta}>
                                                            {message.status === "failed" ? (
                                                                <span className={styles.metaBad}>
                                                                    {message.failureReason || "Failed to send"}
                                                                </span>
                                                            ) : null}
                                                            {message.status === "not_sent" ? (
                                                                <span className={styles.metaWarn}>Not sent</span>
                                                            ) : null}
                                                            {/* A reply from the inbox can be sent again; a bounced
                                                                retention email would only bounce again. */}
                                                            {message.source === "inbox" &&
                                                            (message.status === "failed" || message.status === "not_sent") &&
                                                            !message.delivery &&
                                                            data?.source === "live" ? (
                                                                <button
                                                                    type="button"
                                                                    className={styles.metaAction}
                                                                    onClick={() => void retryReply(selected, message)}
                                                                    disabled={retrying === message.id}
                                                                >
                                                                    {retrying === message.id ? "Sending…" : "Send again"}
                                                                </button>
                                                            ) : null}
                                                            {message.delivery === "delivered" && !message.openedAt ? (
                                                                <span>
                                                                    <Check size={12} aria-hidden="true" /> Delivered
                                                                </span>
                                                            ) : null}
                                                            {message.openedAt ? (
                                                                <span>
                                                                    <Eye size={12} aria-hidden="true" /> Opened {relative(message.openedAt).toLowerCase()}
                                                                </span>
                                                            ) : null}
                                                            {message.clickedAt ? (
                                                                <span>
                                                                    <MousePointerClick size={12} aria-hidden="true" /> Clicked
                                                                </span>
                                                            ) : null}
                                                        </footer>
                                                    ) : null}
                                                </>
                                            ) : null}
                                        </article>
                                    );
                                })}

                                <div className={styles.compose}>
                                    {notice && notice.key === selected.key ? (
                                        <p className={`${styles.notice} ${styles[`notice_${notice.tone}`]}`} role="status">
                                            {notice.text}
                                        </p>
                                    ) : null}
                                    <div className={styles.composeBox}>
                                        <div className={styles.composeField}>
                                            <span>To</span>
                                            <b>
                                                {/* The person being replied to: a colleague who wrote in
                                                    has their own name, not the company's. */}
                                                {[...selected.messages]
                                                    .reverse()
                                                    .find(
                                                        (m) =>
                                                            m.direction === "inbound" &&
                                                            m.fromEmail.toLowerCase() === selected.counterpartEmail.toLowerCase()
                                                    )?.fromName || selected.customerName}{" "}
                                                &lt;{selected.counterpartEmail}&gt;
                                            </b>
                                        </div>
                                        <div className={styles.composeField}>
                                            <span>Subject</span>
                                            <b>Re: {selected.subject}</b>
                                        </div>
                                        <ReplyEditor
                                            key={selected.key}
                                            ref={replyRef}
                                            placeholder="Write your reply…"
                                            onChange={({ text, html }) => setDraftState({ key: selected.key, text, html })}
                                            onSubmit={() => void sendReply()}
                                            footer={
                                                <>
                                                    <span className={styles.composeHint}>⌘ + Enter to send</span>
                                                    <button
                                                        type="button"
                                                        className={styles.buttonPrimary}
                                                        onClick={() => void sendReply()}
                                                        disabled={!draft.text || sending}
                                                    >
                                                        <Send size={14} strokeWidth={1.8} aria-hidden="true" />
                                                        {sending ? "Sending…" : "Send"}
                                                    </button>
                                                </>
                                            }
                                        />
                                    </div>
                                </div>
                            </div>
                        </>
                    ) : (
                        <p className={styles.empty}>
                            {data && threads.length === 0
                                ? "When a customer replies to a retention email, the conversation opens here."
                                : "Select a conversation."}
                        </p>
                    )}
                </section>

                {selected && showAccount ? (
                    <AccountPanel
                        thread={selected}
                        tab={panelTab}
                        onTab={setPanelTab}
                        claude={renderClaudeTab(selected)}
                        onOpenAccount={(id) => router.push(`/dashboard/accounts-at-risk/${id}`)}
                        onAddAccount={data?.source === "live" ? () => void addToAccounts(selected) : undefined}
                        adding={addingAccount === selected.key}
                        onClose={() => setShowAccount(false)}
                    />
                ) : null}
            </div>
        </main>
    );
}

function AccountPanel({
    thread,
    tab,
    onTab,
    claude,
    onOpenAccount,
    onAddAccount,
    adding,
    onClose,
}: {
    thread: InboxThread;
    onClose: () => void;
    onAddAccount?: () => void;
    adding?: boolean;
    tab: "account" | "claude";
    onTab: (tab: "account" | "claude") => void;
    claude: React.ReactNode;
    onOpenAccount: (id: string) => void;
}) {
    const account = thread.account ?? null;
    const contact = [...thread.messages].reverse().find((m) => m.direction === "inbound");
    const tone = account ? riskTone(account) : null;
    const trend =
        account && account.previousRiskScore != null ? account.riskScore - account.previousRiskScore : null;

    return (
        <aside className={styles.panel} aria-label="Account info">
            <div className={styles.acctHead}>
                <span className={styles.avatarLarge} aria-hidden="true">{initials(thread.customerName)}</span>
                <div className={styles.panelIdentity}>
                    <strong>{account?.name ?? thread.customerName}</strong>
                    <span>{contact?.fromName ? `${contact.fromName} · ${thread.counterpartEmail}` : thread.counterpartEmail}</span>
                </div>
                {/* Only shown where the panel covers the conversation and its own toggle. */}
                <button
                    type="button"
                    className={styles.panelClose}
                    onClick={onClose}
                    aria-label="Hide account info"
                    title="Hide account info"
                >
                    <X size={15} strokeWidth={1.8} aria-hidden="true" />
                </button>
            </div>

            <div className={styles.panelTabs} role="tablist" aria-label="Side panel">
                <button
                    type="button"
                    role="tab"
                    aria-selected={tab === "account"}
                    className={tab === "account" ? styles.panelTabActive : undefined}
                    onClick={() => onTab("account")}
                >
                    Account
                </button>
                <button
                    type="button"
                    role="tab"
                    aria-selected={tab === "claude"}
                    aria-label="Claude"
                    title="Claude"
                    className={tab === "claude" ? styles.panelTabActive : undefined}
                    onClick={() => onTab("claude")}
                >
                    <ClaudeMark size={15} />
                </button>
            </div>

            {tab === "claude" ? (
                <div className={styles.panelScroll} role="tabpanel">
                    {claude}
                </div>
            ) : account ? (
                <div className={styles.panelScroll}>
                    <div className={`${styles.acctStatus} ${styles[`acctStatus_${tone}`]}`}>
                        <span className={styles.statusDot} aria-hidden="true" />
                        <strong>{account.status}</strong>
                        <span className={styles.acctRisk}>
                            Risk {account.riskScore}
                            {trend ? (
                                <em className={trend > 0 ? styles.trendUp : styles.trendDown}>
                                    {trend > 0 ? "↑" : "↓"} {Math.abs(trend)}
                                </em>
                            ) : null}
                        </span>
                    </div>

                    <dl className={styles.acctStats}>
                        <div>
                            <dt>MRR</dt>
                            <dd>£{Math.round(account.mrr).toLocaleString("en-GB")}</dd>
                        </div>
                        <div>
                            <dt>Plan</dt>
                            <dd>{account.plan ?? "—"}</dd>
                        </div>
                        <div>
                            <dt>Last active</dt>
                            <dd>{relative(account.lastActiveAt)}</dd>
                        </div>
                        <div>
                            <dt>Active days</dt>
                            <dd>{account.activeDays30d != null ? `${account.activeDays30d} of 30` : "—"}</dd>
                        </div>
                    </dl>

                    <section className={styles.acctSection}>
                        <h3>Why they&apos;re at risk</h3>
                        {account.riskReasons.length ? (
                            <ul className={styles.reasonList}>
                                {account.riskReasons.map((reason) => (
                                    <li key={reason}>{reason}</li>
                                ))}
                            </ul>
                        ) : (
                            <p className={styles.panelNote}>No risk signals right now.</p>
                        )}
                    </section>

                    <section className={styles.acctSection}>
                        <h3>Billing</h3>
                        {account.unpaid.count ? (
                            <p className={styles.billingBad}>
                                £{Math.round(account.unpaid.amount).toLocaleString("en-GB")} unpaid ·{" "}
                                {account.unpaid.count} {account.unpaid.count === 1 ? "invoice" : "invoices"}
                            </p>
                        ) : (
                            <p className={styles.panelNote}>All invoices paid.</p>
                        )}
                    </section>

                    <section className={styles.acctSection}>
                        <h3>Recent outreach</h3>
                        {account.recentActions.length ? (
                            <ul className={styles.outreachList}>
                                {account.recentActions.map((action) => (
                                    <li key={`${action.title}-${action.at}`}>
                                        <span>{action.title}</span>
                                        <small>
                                            {action.status === "failed"
                                                ? "Failed"
                                                : action.replied
                                                  ? "Replied"
                                                  : action.opened
                                                    ? "Opened"
                                                    : "No response"}{" "}
                                            · {relative(action.at).toLowerCase()}
                                        </small>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className={styles.panelNote}>Nothing sent yet.</p>
                        )}
                    </section>

                    <div className={styles.acctFooter}>
                        <button type="button" className={styles.button} onClick={() => onOpenAccount(account.id)}>
                            Open account
                        </button>
                    </div>
                </div>
            ) : (
                <div className={styles.panelScroll}>
                    <section className={styles.acctSection}>
                        <p className={styles.panelNote}>
                            {thread.counterpartEmail} doesn&apos;t match a customer in Cobrai, so there&apos;s no risk or billing
                            data for this conversation.
                        </p>
                        {onAddAccount ? (
                            <button
                                type="button"
                                className={`${styles.button} ${styles.addAccount}`}
                                onClick={onAddAccount}
                                disabled={adding}
                            >
                                <UserPlus size={14} strokeWidth={1.8} aria-hidden="true" />
                                {adding ? "Adding…" : "Add to Accounts"}
                            </button>
                        ) : null}
                    </section>
                </div>
            )}
        </aside>
    );
}
