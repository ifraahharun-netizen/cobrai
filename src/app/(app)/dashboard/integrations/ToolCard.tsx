"use client";

import { useState, type FormEvent } from "react";
import { ExternalLink } from "lucide-react";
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
    busy: "connect" | "disconnect" | "sync" | "test" | "project" | null;
    error: string | null;
    onToggle: () => void;
    onCancel: () => void;
    onConnect: (values: Record<string, string>) => void;
    onDisconnect: () => void;
    onChooseProject: (projectId: string) => void;
};

export function ToolCard({ tool, status, loaded, panel, busy, error, ...on }: Props) {
    const { connected, choices } = status;
    const soon = tool.method === "soon";
    const alerts = tool.method === "webhook";
    const message = error ?? (connected && !panel ? status.lastError : null);

    return (
        <article id={`tool-${tool.key}`} className={styles.card}>
            <div className={styles.cardBody}>
                <div className={styles.cardTop}>
                    <span className={styles.logo} style={{ color: tool.colour }} aria-hidden="true">
                        <tool.Icon size={26} />
                    </span>
                    {soon ? (
                        <span className={styles.soon}>Coming soon</span>
                    ) : tool.website ? (
                        <a
                            className={styles.siteLink}
                            href={`https://${tool.website}`}
                            target="_blank"
                            rel="noopener noreferrer"
                        >
                            {tool.website}
                            <ExternalLink size={13} aria-hidden="true" />
                            <span className={styles.srOnly}> (opens in a new tab)</span>
                        </a>
                    ) : null}
                </div>
                <h3>{tool.name}</h3>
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

            {panel === "connect" && tool.fields ? (
                <ConnectForm tool={tool} busy={busy === "connect"} onCancel={on.onCancel} onConnect={on.onConnect} />
            ) : null}

            {choices && !panel ? (
                <ProjectChoice choices={choices} busy={busy === "project"} onChoose={on.onChooseProject} />
            ) : null}

            {panel === "disconnect" ? (
                <div className={styles.cardPanel}>
                    <p>
                        <strong>Disconnect {tool.name}?</strong>{" "}
                        {alerts
                            ? "Alerts will stop. You'll need the webhook URL to connect again."
                            : ["zendesk", "intercom", "mixpanel", "posthog"].includes(tool.key)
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
                    <span className={`${styles.toggleLabel} ${connected ? styles.toggleOn : ""}`}>
                        {busy === "connect"
                            ? "Connecting…"
                            : !loaded
                                ? "Checking…"
                                : connected
                                    ? "Connected"
                                    : choices
                                        ? "Choose a project"
                                        : "Not connected"}
                    </span>
                    <div className={styles.cardTools}>
                        <button
                            type="button"
                            role="switch"
                            aria-checked={connected || Boolean(choices)}
                            aria-label={`${tool.name} connection`}
                            className={styles.toggle}
                            disabled={!loaded || !!busy}
                            onClick={on.onToggle}
                        >
                            <span />
                        </button>
                    </div>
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

function ProjectChoice({ choices, busy, onChoose }: {
    choices: Array<{ id: string; name: string }>;
    busy: boolean;
    onChoose: (projectId: string) => void;
}) {
    const [projectId, setProjectId] = useState("");

    function submit(e: FormEvent) {
        e.preventDefault();
        if (projectId) onChoose(projectId);
    }

    return (
        <form className={`${styles.cardPanel} ${styles.form}`} onSubmit={submit}>
            <p>You gave Cobrai access to more than one project. Choose the one your customers use.</p>
            <div className={styles.field}>
                <label htmlFor="project-choice">Project</label>
                <select id="project-choice" required value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                    <option value="" disabled>Choose a project</option>
                    {choices.map((choice) => (
                        <option key={choice.id} value={choice.id}>{choice.name}</option>
                    ))}
                </select>
            </div>
            <div className={styles.panelActions}>
                <button type="submit" className={styles.buttonPrimary} disabled={busy || !projectId}>
                    {busy ? "Saving…" : "Use this project"}
                </button>
            </div>
        </form>
    );
}
