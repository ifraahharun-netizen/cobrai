"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import { ExternalLink } from "lucide-react";
import { SiResend } from "react-icons/si";
import { getFirebaseAuth } from "@/lib/firebase.client";
import { startIntegrationConnect, startZendeskSignIn } from "@/lib/integrations/startConnect.client";
import { HEADER_LOGOS } from "./headerLogos";
import { RequestToolDialog } from "./RequestToolDialog";
import { ResendSetup } from "./ResendSetup";
import { ToolCard } from "./ToolCard";
import { CATEGORIES, TOOLS as ALL_TOOLS, connectErrorMessage, withSignIn, type ToolInfo, type ToolStatus } from "./tools";
import styles from "./integrations.module.css";


type IntegrationRow = {
    provider: string;
    status: string;
    lastSyncedAt?: string | null;
    lastSyncError?: string | null;
    externalAccountId?: string | null;
    externalAccountName?: string | null;
    choices?: Array<{ id: string; name: string }>;
};

type Action = "connect" | "disconnect" | "sync" | "test" | "project";

const messageOf = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export default function IntegrationsPage() {
    const [user, setUser] = useState<User | null>(null);
    const [rows, setRows] = useState<IntegrationRow[]>([]);
    const [unavailable, setUnavailable] = useState<string[]>([]);
    const [signIn, setSignIn] = useState<string[]>([]);
    const [loaded, setLoaded] = useState(false);
    const [toast, setToast] = useState<string | null>(null);
    const [requesting, setRequesting] = useState<string | null>(null);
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
            setSignIn(Array.isArray(data.signIn) ? data.signIn : []);
            setLoaded(true);
            // From "Verify domain" links: jump to Resend once the cards above have their final size.
            if (window.location.hash === "#resend") {
                window.history.replaceState(null, "", window.location.pathname);
                window.setTimeout(() => document.getElementById("resend")?.scrollIntoView({ block: "start" }), 100);
            }
        } catch (e) {
            setToast(messageOf(e, "Couldn't load your connections. Refresh the page."));
        }
    }, []);

    // Back from a sign-in (Stripe, HubSpot, Salesforce, Intercom, PostHog, Zendesk): say how it went, then tidy the address.
    const showConnectResult = useCallback(() => {
        const params = new URLSearchParams(window.location.search);
        const tool = ALL_TOOLS.find((t) => (t.method === "oauth" || t.key === "zendesk") && params.has(t.key));
        const name = tool?.name;
        const result = tool ? params.get(tool.key) : null;
        const error = params.get("error");
        if (!name && !error) return;

        if (error) setToast(connectErrorMessage(error));
        else if (result === "connected") setToast(`${name} connected. The first sync is running.`);
        else if (result === "choose_project") setToast(`${name} connected. Choose which project Cobrai should read.`);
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
            ["stripe", "hubspot", "salesforce", "zendesk", "intercom", "mixpanel", "posthog"].includes(r.provider) &&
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
        () =>
            ALL_TOOLS.map((tool) =>
                unavailable.includes(tool.key)
                    ? { ...tool, method: "soon" as const }
                    : signIn.includes(tool.key)
                        ? withSignIn(tool)
                        : tool
            ),
        [unavailable, signIn]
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
                        choices: row?.status === "choose_project" && row.choices?.length ? row.choices : null,
                        pending: row?.status === "pending",
                        account: row?.externalAccountName || row?.externalAccountId || null,
                        lastSyncedAt: row?.lastSyncedAt || null,
                        lastError: row?.lastSyncError || null,
                    },
                ];
            })
        );
    }, [rows, TOOLS]);

    // Resend has its own section below the cards.
    const CARD_TOOLS = TOOLS.filter((tool) => tool.method !== "domain");
    // Waiting for a project counts as on: switching it off cancels the connection.
    const isConnected = (tool: ToolInfo) => statuses.get(tool.key)!.connected || Boolean(statuses.get(tool.key)!.choices);

    function openPanel(tool: ToolInfo, mode: "connect" | "disconnect") {
        setCardError(null);
        setPanel({ key: tool.key, mode });
    }

    /** The card's switch: off asks first, on starts connecting. */
    function toggle(tool: ToolInfo) {
        if (panel?.key === tool.key) setPanel(null);
        else if (isConnected(tool)) openPanel(tool, "disconnect");
        else if (tool.fields) openPanel(tool, "connect");
        else connect(tool);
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
        if (tool.method === "signin") {
            if (!user) return;
            setWorking({ key: tool.key, action: "connect" });
            setCardError(null);
            try {
                await startZendeskSignIn(user, values?.subdomain ?? "");
            } catch (e) {
                setCardError({ key: tool.key, message: messageOf(e, `Couldn't start the ${tool.name} connection.`) });
                setWorking(null);
            }
            return;
        }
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
            await startIntegrationConnect(user, tool.key as "stripe" | "hubspot" | "salesforce" | "posthog" | "intercom");
        } catch (e) {
            setCardError({ key: tool.key, message: messageOf(e, `Couldn't start the ${tool.name} connection.`) });
            setWorking(null);
        }
    }

    async function chooseProject(tool: ToolInfo, projectId: string) {
        if (await post(tool, "project", { projectId })) setToast(`${tool.name} connected. The first sync is running.`);
    }

    async function disconnect(tool: ToolInfo) {
        if (await post(tool, "disconnect")) {
            setPanel(null);
            setToast(`${tool.name} disconnected.`);
        }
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
                    <div className={styles.toolbarRight}>
                        <button type="button" className={styles.button} onClick={() => openRequest("")} disabled={!user}>
                            Request a tool
                        </button>
                    </div>
                </div>

                {CATEGORIES.map((category) => {
                    const tools = CARD_TOOLS.filter((tool) => tool.category === category.name);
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
                                            onCancel={() => setPanel(null)}
                                            onConnect={(values) => connect(tool, values)}
                                            onDisconnect={() => disconnect(tool)}
                                            onChooseProject={(projectId) => chooseProject(tool, projectId)}
                                        />
                                    );
                                })}
                            </div>
                        </section>
                    );
                })}

                <section id="resend" className={`${styles.section} ${styles.resendSection}`}>
                    <h2>Email sending</h2>
                    <p>Send retention emails to your customers from your own domain, through Resend.</p>
                    <div className={styles.setupCard}>
                        <div className={styles.resendHead}>
                            <span className={styles.logo} style={{ color: "#000000" }} aria-hidden="true">
                                <SiResend size={24} />
                            </span>
                            <h3>Resend</h3>
                            <a className={styles.siteLink} href="https://resend.com" target="_blank" rel="noopener noreferrer">
                                resend.com
                                <ExternalLink size={13} aria-hidden="true" />
                                <span className={styles.srOnly}> (opens in a new tab)</span>
                            </a>
                        </div>
                        {user ? <ResendSetup user={user} /> : <p className={styles.fieldNote}>Loading your email settings…</p>}
                    </div>
                </section>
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

            {toast ? <div className={styles.toast} role="status">{toast}</div> : null}
        </main>
    );
}
