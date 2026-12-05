"use client";

import { useState, type FormEvent } from "react";
import { RefreshCw, Send, Trash2 } from "lucide-react";
import type { ToolInfo, ToolStatus } from "./tools";
import styles from "./integrations.module.css";

function formatWhen(iso: string) {
    return new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

type Props = {
    tool: ToolInfo;
    status: ToolStatus;
    loaded: boolean;
    /** Opened inside the card: the connect form or the disconnect question. */
    panel: "connect" | "disconnect" | null;
    busy: "connect" | "disconnect" | "sync" | "test" | null;
    error: string | null;
    onToggle: () => void;
    onAskDisconnect: () => void;
    onCancel: () => void;
    onConnect: (values: Record<string, string>) => void;
    onDisconnect: () => void;
    onSync: () => void;
    onTest: () => void;
};

export function ToolCard({ tool, status, loaded, panel, busy, error, ...on }: Props) {
    const { connected } = status;
    const soon = tool.method === "soon";
    const alerts = tool.method === "webhook";
    const message = error ?? (connected && !panel ? status.lastError : null);

    return (
        <article id={`tool-${tool.key}`} className={styles.card}>
            <div className={styles.cardBody}>
                <span className={styles.logo} style={{ color: tool.colour }} aria-hidden="true">
                    <tool.Icon size={22} />
                </span>
                <div className={styles.cardText}>
                    <div className={styles.cardTitle}>
                        <h3>{tool.name}</h3>
                        {soon ? <span className={styles.soon}>Coming soon</span> : null}
                    </div>
                    <p>{tool.desc}</p>
                    {connected && status.lastSyncedAt && tool.method !== "domain" ? (
                        <p className={styles.synced}>
                            {alerts ? "Last alert" : "Last synced"} {formatWhen(status.lastSyncedAt)}
                        </p>
                    ) : tool.method === "domain" && status.account ? (
                        <p className={styles.synced}>
                            {status.account}
                            {status.pending ? ", waiting for verification" : ""}
                        </p>
                    ) : null}
                </div>
            </div>

            {panel === "connect" && tool.fields ? (
                <ConnectForm tool={tool} busy={busy === "connect"} onCancel={on.onCancel} onConnect={on.onConnect} />
            ) : null}

            {panel === "disconnect" ? (
                <div className={styles.cardPanel}>
                    <p>
                        <strong>Disconnect {tool.name}?</strong>{" "}
                        {alerts
                            ? "Alerts will stop. You'll need the webhook URL to connect again."
                            : ["zendesk", "intercom", "mixpanel"].includes(tool.key)
                                ? "Its data will stop counting towards risk scores."
                                : "Cobrai will stop syncing. Data already synced stays in Cobrai."}
                    </p>
                    <div className={styles.panelActions}>
                        <button type="button" className={styles.button} onClick={on.onCancel} disabled={!!busy} autoFocus>
                            Cancel
                        </button>
                        <button type="button" className={styles.buttonDanger} onClick={on.onDisconnect} disabled={!!busy}>
                            {busy === "disconnect" ? "Disconnecting…" : "Disconnect"}
                        </button>
                    </div>
                </div>
            ) : null}

            {message ? <p className={styles.cardError} role="alert">{message}</p> : null}

            {soon ? null : (
                <div className={styles.cardFooter}>
                    <button
                        type="button"
                        role="switch"
                        aria-checked={connected}
                        aria-label={`${tool.name} connection`}
                        className={styles.toggle}
                        disabled={!loaded || !!busy}
                        onClick={on.onToggle}
                    >
                        <span />
                    </button>
                    <span className={`${styles.toggleLabel} ${connected ? styles.toggleOn : ""}`} aria-hidden="true">
                        {busy === "connect" ? "Connecting…" : !loaded ? "Checking…" : connected ? "Connected" : "Not connected"}
                    </span>

                    {connected && tool.method !== "domain" ? (
                        <div className={styles.cardTools}>
                            <button
                                type="button"
                                className={styles.iconButton}
                                aria-label={alerts ? `Send a test to ${tool.name}` : `Sync ${tool.name} now`}
                                title={alerts ? "Send a test" : "Sync now"}
                                disabled={!!busy}
                                onClick={alerts ? on.onTest : on.onSync}
                            >
                                {alerts ? (
                                    <Send size={15} aria-hidden="true" />
                                ) : (
                                    <RefreshCw size={15} aria-hidden="true" className={busy === "sync" ? styles.spin : undefined} />
                                )}
                            </button>
                            <button
                                type="button"
                                className={`${styles.iconButton} ${styles.trashButton}`}
                                aria-label={`Disconnect ${tool.name}`}
                                title="Disconnect"
                                disabled={!!busy}
                                onClick={on.onAskDisconnect}
                            >
                                <Trash2 size={15} aria-hidden="true" />
                            </button>
                        </div>
                    ) : null}
                </div>
            )}
        </article>
    );
}

function ConnectForm({ tool, busy, onCancel, onConnect }: {
    tool: ToolInfo;
    busy: boolean;
    onCancel: () => void;
    onConnect: (values: Record<string, string>) => void;
}) {
    const [values, setValues] = useState<Record<string, string>>({});
    const set = (name: string, value: string) => setValues((prev) => ({ ...prev, [name]: value }));

    function submit(e: FormEvent) {
        e.preventDefault();
        onConnect(values);
    }

    return (
        <form className={`${styles.cardPanel} ${styles.form}`} onSubmit={submit}>
            <ol>{tool.steps?.map((step) => <li key={step}>{step}</li>)}</ol>
            {tool.fields?.map((field, i) => {
                const id = `${tool.key}-${field.name}`;
                return (
                    <div key={field.name} className={styles.field}>
                        <label htmlFor={id}>{field.label}</label>
                        {field.options ? (
                            <select id={id} required value={values[field.name] ?? ""} onChange={(e) => set(field.name, e.target.value)}>
                                <option value="" disabled>Choose a region</option>
                                {field.options.map((option) => (
                                    <option key={option.value} value={option.value}>{option.label}</option>
                                ))}
                            </select>
                        ) : (
                            <input
                                id={id}
                                type={field.type}
                                required
                                maxLength={500}
                                autoFocus={i === 0}
                                autoComplete={field.type === "password" ? "new-password" : "off"}
                                spellCheck={false}
                                placeholder={field.placeholder}
                                value={values[field.name] ?? ""}
                                onChange={(e) => set(field.name, e.target.value)}
                            />
                        )}
                    </div>
                );
            })}
            <div className={styles.panelActions}>
                <button type="button" className={styles.button} onClick={onCancel} disabled={busy}>Cancel</button>
                <button type="submit" className={styles.buttonPrimary} disabled={busy}>
                    {busy ? "Connecting…" : `Connect ${tool.name}`}
                </button>
            </div>
        </form>
    );
}
