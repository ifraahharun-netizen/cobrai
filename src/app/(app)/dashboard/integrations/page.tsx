"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { useRouter } from "next/navigation";
import { Plus, Search } from "lucide-react";
import { getFirebaseAuth } from "@/lib/firebase.client";
import { startIntegrationConnect } from "@/lib/integrations/startConnect.client";
import { HEADER_LOGOS } from "./headerLogos";
import { RequestToolDialog } from "./RequestToolDialog";
import { Modal } from "./Modal";
import { ToolCard } from "./ToolCard";
import { CATEGORIES, TOOLS as ALL_TOOLS, connectErrorMessage, type ToolInfo, type ToolStatus } from "./tools";
import styles from "./integrations.module.css";

const RESEND_SETTINGS = "/dashboard/settings?tab=Integration&section=resend";

type IntegrationRow = {
    provider: string;
    status: string;
    lastSyncedAt?: string | null;
    lastSyncError?: string | null;
    externalAccountId?: string | null;
    externalAccountName?: string | null;
};

type Action = "connect" | "disconnect" | "sync" | "test";

type View = "all" | "connected" | "disconnected";

const messageOf = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export default function IntegrationsPage() {
    const router = useRouter();
    const [user, setUser] = useState<User | null>(null);
    const [rows, setRows] = useState<IntegrationRow[]>([]);
    const [unavailable, setUnavailable] = useState<string[]>([]);
    const [loaded, setLoaded] = useState(false);
    const [view, setView] = useState<View>("all");
    const [query, setQuery] = useState("");
    const [toast, setToast] = useState<string | null>(null);
    const [requesting, setRequesting] = useState<string | null>(null);
    const [picking, setPicking] = useState(false);
    const [panel, setPanel] = useState<{ key: string; mode: "connect" | "disconnect" } | null>(null);
    const [working, setWorking] = useState<{ key: string; action: Action } | null>(null);
    const [cardError, setCardError] = useState<{ key: string; message: string } | null>(null);
    const [sending, setSending] = useState(false);
    const [requestError, setRequestError] = useState<string | null>(null);

    const loadStatus = useCallback(async (user: User) => {
        try {
            const token = await user.getIdToken();
            const res = await fetch("/api/integrations/status", {
                headers: { Authorization: `Bearer ${token}` },
                cache: "no-store",
            });
            const data = await res.json().catch(() => null);
            if (!res.ok || !data?.ok) throw new Error(data?.error);
            setRows(Array.isArray(data.integrations) ? data.integrations : []);
            setUnavailable(Array.isArray(data.unavailable) ? data.unavailable : []);
            setLoaded(true);
        } catch (e) {
            setToast(messageOf(e, "Couldn't load your connections. Refresh the page."));
        }
    }, []);

    // Back from Stripe or HubSpot: say how it went, then tidy the address.
    const showConnectResult = useCallback(() => {
        const params = new URLSearchParams(window.location.search);
        const tool = ALL_TOOLS.find((t) => t.method === "oauth" && params.has(t.key));
        const name = tool?.name;
        const result = tool ? params.get(tool.key) : null;
        const error = params.get("error");
        if (!name && !error) return;

        if (error) setToast(connectErrorMessage(error));
        else if (result === "connected") setToast(`${name} connected. The first sync is running.`);
        else setToast(`${name} didn't complete the connection. Try again.`);
        window.history.replaceState(null, "", window.location.pathname);
    }, []);

    useEffect(
        () =>
            onAuthStateChanged(getFirebaseAuth(), (signedIn) => {
                setUser(signedIn);
                if (!signedIn) return;
                showConnectResult();
                loadStatus(signedIn);
            }),
        [showConnectResult, loadStatus]
    );

    // While a first sync runs in the background, keep checking for its result.
    const firstSyncRunning = rows.some(
        (r) =>
            ["stripe", "hubspot", "zendesk", "intercom", "mixpanel"].includes(r.provider) &&
            r.status === "connected" &&
            !r.lastSyncedAt &&
            !r.lastSyncError
    );
    useEffect(() => {
        if (!firstSyncRunning || !user) return;
        const timer = window.setInterval(() => loadStatus(user), 15_000);
        return () => window.clearInterval(timer);
    }, [firstSyncRunning, user, loadStatus]);

    useEffect(() => {
        if (!toast) return;
        const timer = window.setTimeout(() => setToast(null), 8000);
        return () => window.clearTimeout(timer);
    }, [toast]);

    const TOOLS = useMemo(
        () => ALL_TOOLS.map((tool) => (unavailable.includes(tool.key) ? { ...tool, method: "soon" as const } : tool)),
        [unavailable]
    );

    const statuses = useMemo(() => {
        const byProvider = new Map(rows.map((row) => [row.provider.toLowerCase(), row]));
        return new Map<string, ToolStatus>(
            TOOLS.map((tool) => {
                const row = tool.method === "soon" ? undefined : byProvider.get(tool.key);
                return [
                    tool.key,
                    {
                        connected: row?.status === "connected",
                        pending: row?.status === "pending",
                        account: row?.externalAccountName || row?.externalAccountId || null,
                        lastSyncedAt: row?.lastSyncedAt || null,
                        lastError: row?.lastSyncError || null,
                    },
                ];
            })
        );
    }, [rows, TOOLS]);

    const isConnected = (tool: ToolInfo) => statuses.get(tool.key)!.connected;
    const connectedCount = TOOLS.filter(isConnected).length;
    const needle = query.trim().toLowerCase();
    const visible = TOOLS.filter(
        (tool) =>
            (view === "all" || isConnected(tool) === (view === "connected")) &&
            (!needle || `${tool.name} ${tool.desc} ${tool.signals.join(" ")}`.toLowerCase().includes(needle))
    );
    const available = TOOLS.filter((tool) => tool.method !== "soon" && !isConnected(tool));

    const views: Array<{ key: View; label: string; count: number }> = [
        { key: "all", label: "All applications", count: TOOLS.length },
        { key: "connected", label: "Connected", count: connectedCount },
        { key: "disconnected", label: "Not connected", count: TOOLS.length - connectedCount },
    ];

    function openPanel(tool: ToolInfo, mode: "connect" | "disconnect") {
        setCardError(null);
        setPanel({ key: tool.key, mode });
    }

    /** The card's switch: off asks first, on starts connecting. */
    function toggle(tool: ToolInfo) {
        if (tool.method === "domain") router.push(RESEND_SETTINGS);
        else if (panel?.key === tool.key) setPanel(null);
        else if (isConnected(tool)) openPanel(tool, "disconnect");
        else if (tool.fields) openPanel(tool, "connect");
        else connect(tool);
    }

    function pick(tool: ToolInfo) {
        setPicking(false);
        setView("all");
        setQuery("");
        if (panel?.key !== tool.key) toggle(tool);
        window.requestAnimationFrame(() =>
            document.getElementById(`tool-${tool.key}`)?.scrollIntoView({ block: "center" })
        );
    }

    /** POSTs to one of the tool's routes, keeping errors inside the card. */
    async function post(tool: ToolInfo, action: Action, body?: unknown) {
        if (!user) return null;
        setWorking({ key: tool.key, action });
        setCardError(null);
        try {
            const token = await user.getIdToken();
            const res = await fetch(`/api/integrations/${tool.key}/${action}`, {
                method: "POST",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: body ? JSON.stringify(body) : undefined,
            });
            const data = await res.json().catch(() => null);
            if (!res.ok || !data?.ok) throw new Error(data?.error);
            return data;
        } catch (e) {
            setCardError({ key: tool.key, message: messageOf(e, `Something went wrong with ${tool.name}. Try again.`) });
            return null;
        } finally {
            setWorking(null);
            loadStatus(user);
        }
    }

    async function connect(tool: ToolInfo, values?: Record<string, string>) {
        if (tool.fields) {
            if (await post(tool, "connect", values)) {
                setPanel(null);
                setToast(
                    tool.method === "webhook"
                        ? `${tool.name} connected. A test was sent.`
                        : `${tool.name} connected. The first sync is running.`
                );
            }
            return;
        }
        if (!user) return;
        setWorking({ key: tool.key, action: "connect" });
        setCardError(null);
        try {
            await startIntegrationConnect(user, tool.key as "stripe" | "hubspot" | "intercom");
        } catch (e) {
            setCardError({ key: tool.key, message: messageOf(e, `Couldn't start the ${tool.name} connection.`) });
            setWorking(null);
        }
    }

    async function disconnect(tool: ToolInfo) {
        if (await post(tool, "disconnect")) {
            setPanel(null);
            setToast(`${tool.name} disconnected.`);
        }
    }

    async function sync(tool: ToolInfo) {
        const data = await post(tool, "sync");
        if (!data) return;
        const count = Number(tool.key === "stripe" ? data.synced?.customers : data.result?.synced) || 0;
        if (tool.key === "zendesk" || tool.key === "intercom") {
            const { tickets = 0, customers = 0 } = data.result ?? {};
            setToast(`${tool.name} synced: ${tickets} open, matched to ${customers} ${customers === 1 ? "account" : "accounts"}.`);
            return;
        }
        if (tool.key === "mixpanel") {
            const { users = 0, customers = 0 } = data.result ?? {};
            setToast(`${tool.name} synced: ${users} users, matched to ${customers} ${customers === 1 ? "account" : "accounts"}.`);
            return;
        }
        const noun = tool.key === "stripe" ? ["customer", "customers"] : ["company", "companies"];
        setToast(`${tool.name} synced: ${count} ${count === 1 ? noun[0] : noun[1]}.`);
    }

    function openRequest(tool: string) {
        setRequestError(null);
        setRequesting(tool.slice(0, 80));
    }

    /** Saved and emailed to Cobrai as a support request. */
    async function requestTool(tool: string, reason: string) {
        if (!user) return;
        setSending(true);
        setRequestError(null);
        try {
            const token = await user.getIdToken();
            const res = await fetch("/api/support/request", {
                method: "POST",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({
                    email: user.email,
                    name: user.displayName ?? "",
                    request: `Tool request: ${tool}${reason ? `\n\nWhat for: ${reason}` : ""}`,
                }),
            });
            const data = await res.json().catch(() => null);
            if (!res.ok || !data?.ok) throw new Error(data?.error);
            setRequesting(null);
            setToast(`Thanks. We've got your request for ${tool}.`);
        } catch (e) {
            setRequestError(messageOf(e, "Couldn't send your request. Try again."));
        } finally {
            setSending(false);
        }
    }

    async function test(tool: ToolInfo) {
        if (await post(tool, "test")) {
            setToast(`Test sent to ${tool.name}.`);
        }
    }

    return (
        <main className={styles.page}>
            <header className={styles.hero}>
                <div className={styles.heroCard}>
                    <p className={styles.eyebrow}>Connect your tools</p>
                    <h1>Integrations</h1>
                    <p className={styles.heroText}>
                        Connect your billing, CRM, email and alerts so Cobrai can spot accounts at risk and help you
                        keep them. Using something else? Request it.
                    </p>
                    <div className={styles.logoRows} aria-hidden="true">
                        {HEADER_LOGOS.map((logos, row) => (
                            <div key={row} className={styles.logoRow}>
                                {/* Repeated either side so wide screens have no gaps. */}
                                {[...logos, ...logos, ...logos].map(({ Icon, colour }, i) => (
                                    <span key={i} className={styles.logoTile} style={{ color: colour }}>
                                        <Icon size={24} />
                                    </span>
                                ))}
                            </div>
                        ))}
                    </div>
                </div>
            </header>

            <div className={styles.panel}>
                <div className={styles.toolbar}>
                    <div className={styles.viewTabs} role="group" aria-label="Filter integrations">
                        {views.map((item) => (
                            <button
                                key={item.key}
                                type="button"
                                aria-pressed={view === item.key}
                                className={view === item.key ? styles.viewTabActive : undefined}
                                onClick={() => setView(item.key)}
                            >
                                {item.label}
                                <span>{loaded || item.key === "all" ? item.count : "–"}</span>
                            </button>
                        ))}
                    </div>

                    <div className={styles.toolbarRight}>
                        <label className={styles.search}>
                            <Search size={16} aria-hidden="true" />
                            <input
                                type="search"
                                aria-label="Search integrations"
                                placeholder="Search integrations"
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                            />
                        </label>
                        <button type="button" className={styles.button} onClick={() => openRequest("")} disabled={!user}>
                            Request a tool
                        </button>
                        <button
                            type="button"
                            className={styles.buttonPrimary}
                            onClick={() => setPicking(true)}
                            disabled={!loaded}
                        >
                            <Plus size={16} aria-hidden="true" />
                            Add integration
                        </button>
                    </div>
                </div>

                {CATEGORIES.map((category) => {
                    const tools = visible.filter((tool) => tool.category === category.name);
                    if (!tools.length) return null;
                    return (
                        <section key={category.name} className={styles.section}>
                            <h2>{category.name}</h2>
                            <p>{category.text}</p>

                            <div className={styles.grid}>
                                {tools.map((tool) => {
                                    return (
                                        <ToolCard
                                            key={tool.key}
                                            tool={tool}
                                            status={statuses.get(tool.key)!}
                                            loaded={loaded}
                                            panel={panel?.key === tool.key ? panel.mode : null}
                                            busy={working?.key === tool.key ? working.action : null}
                                            error={cardError?.key === tool.key ? cardError.message : null}
                                            onToggle={() => toggle(tool)}
                                            onAskDisconnect={() => openPanel(tool, "disconnect")}
                                            onCancel={() => setPanel(null)}
                                            onConnect={(values) => connect(tool, values)}
                                            onDisconnect={() => disconnect(tool)}
                                            onSync={() => sync(tool)}
                                            onTest={() => test(tool)}
                                        />
                                    );
                                })}
                            </div>
                        </section>
                    );
                })}

                {visible.length === 0 ? (
                    <p className={styles.empty}>
                        {needle
                            ? `No integrations match “${query.trim()}”.`
                            : !loaded
                                ? "Loading your connections…"
                                : view === "connected"
                                    ? "Nothing connected yet. Start with Stripe to see your revenue."
                                    : "Every tool is connected."}
                    </p>
                ) : null}
                {visible.length === 0 && needle ? (
                    <div className={styles.emptyAction}>
                        <button type="button" className={styles.button} onClick={() => openRequest(query.trim())} disabled={!user}>
                            Request “{query.trim().slice(0, 30)}”
                        </button>
                    </div>
                ) : null}
            </div>

            {requesting !== null ? (
                <RequestToolDialog
                    initialTool={requesting}
                    busy={sending}
                    error={requestError}
                    onClose={() => {
                        if (!sending) setRequesting(null);
                    }}
                    onSubmit={requestTool}
                />
            ) : null}

            {picking ? (
                <Modal label="Add integration" onClose={() => setPicking(false)}>
                    <div className={styles.pickerHead}>
                        <h2>Add integration</h2>
                        <p>Tools you can connect now.</p>
                    </div>
                    {available.length ? (
                        <ul className={styles.picker}>
                            {available.map((tool) => (
                                <li key={tool.key}>
                                    <button type="button" onClick={() => pick(tool)}>
                                        <span className={styles.logo} style={{ color: tool.colour }} aria-hidden="true">
                                            <tool.Icon size={20} />
                                        </span>
                                        <span>
                                            <strong>{tool.name}</strong>
                                            {tool.desc}
                                        </span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className={styles.empty}>Everything available is already connected.</p>
                    )}
                </Modal>
            ) : null}

            {toast ? <div className={styles.toast} role="status">{toast}</div> : null}
        </main>
    );
}
