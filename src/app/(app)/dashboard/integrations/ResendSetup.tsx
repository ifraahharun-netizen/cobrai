"use client";

import { useCallback, useEffect, useState, type ChangeEvent } from "react";
import type { User } from "firebase/auth";
import styles from "./integrations.module.css";

/** Setting up the domain Cobrai sends retention emails from, through Resend. */

type DnsRecord = {
    record?: string;
    name?: string;
    type?: string;
    status?: string;
    value?: string;
    priority?: number | string;
};

type EmailSettings = {
    resendDomainId: string | null;
    sendingDomain: string | null;
    sendingDomainStatus: string | null;
    sendingDomainRecords: DnsRecord[] | null;
    senderName: string | null;
    senderEmail: string | null;
    senderReplyTo: string | null;
    replyDomain?: string | null;
    replyDomainStatus?: string | null;
    replyDomainRecords?: DnsRecord[] | null;
    repliesTo?: string | null;
    ready: boolean;
};

type Form = { domain: string; senderName: string; senderEmail: string; senderReplyTo: string };

function normaliseDomain(value: string) {
    return value
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .replace(/^www\./, "")
        .replace(/\/.*$/, "")
        .replace(/\.$/, "");
}

function domainStatus(status: string | null | undefined) {
    switch (status) {
        case null:
        case undefined:
        case "":
            return "Not connected";
        case "verified":
            return "Verified";
        case "not_started":
            return "Waiting for DNS records";
        case "pending":
            return "Checking DNS records";
        case "temporary_failure":
            return "Temporary failure, try again";
        case "failure":
            return "Verification failed";
        default:
            return status.replace(/_/g, " ");
    }
}

function recordStatus(status: string | undefined) {
    switch ((status || "").toLowerCase()) {
        case "verified":
            return { label: "Verified", good: true };
        case "pending":
            return { label: "Checking", good: false };
        case "failed":
        case "failure":
            return { label: "Failed", good: false };
        case "temporary_failure":
            return { label: "Retrying", good: false };
        default:
            return { label: "Not added yet", good: false };
    }
}

function CopyButton({ text, label }: { text: string; label: string }) {
    const [copied, setCopied] = useState(false);
    return (
        <button
            type="button"
            className={styles.copyButton}
            aria-label={`Copy ${label}`}
            onClick={async () => {
                try {
                    await navigator.clipboard.writeText(text);
                    setCopied(true);
                    window.setTimeout(() => setCopied(false), 1500);
                } catch {
                    // Clipboard blocked: the text can still be selected.
                }
            }}
        >
            {copied ? "Copied" : "Copy"}
        </button>
    );
}

/** One row per record: what to add, where, and whether Resend has seen it. */
function Records({ records, withPriority }: { records: DnsRecord[]; withPriority?: boolean }) {
    return (
        <ul className={styles.dnsList}>
            {records.map((record, index) => {
                const name = record.name || record.record || "";
                const status = recordStatus(record.status);
                return (
                    <li key={`${name || "record"}-${index}`} className={styles.dnsRecord}>
                        <div className={styles.dnsMeta}>
                            <span className={styles.dnsType}>{record.type || "—"}</span>
                            <code className={styles.dnsName}>{name || "@"}</code>
                            {name ? <CopyButton text={name} label={`${record.type || ""} record name`} /> : null}
                            {withPriority && record.priority != null ? (
                                <span className={styles.dnsPriority}>Priority {record.priority}</span>
                            ) : null}
                            <span className={`${styles.dnsStatus} ${status.good ? styles.dnsStatusGood : ""}`}>
                                {status.label}
                            </span>
                        </div>
                        {record.value ? (
                            <div className={styles.dnsValue}>
                                <code>{record.value}</code>
                                <CopyButton text={record.value} label={`${record.type || ""} record value`} />
                            </div>
                        ) : null}
                    </li>
                );
            })}
        </ul>
    );
}

export function ResendSetup({ user }: { user: User | null }) {
    const [settings, setSettings] = useState<EmailSettings | null>(null);
    const [form, setForm] = useState<Form>({ domain: "", senderName: "", senderEmail: "", senderReplyTo: "" });
    const [busy, setBusy] = useState<"connect" | "verify" | "save" | null>(null);
    const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

    const call = useCallback(
        async (path: string, body?: unknown) => {
            if (!user) throw new Error("Please sign in again.");
            const token = await user.getIdToken();
            const res = await fetch(`/api/email/domain/${path}`, {
                method: body === undefined && path === "settings" ? "GET" : "POST",
                cache: "no-store",
                headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
                body: body ? JSON.stringify(body) : undefined,
            });
            const data = await res.json().catch(() => null);
            if (!res.ok) throw new Error(data?.error || "Something went wrong. Try again.");
            return data;
        },
        [user]
    );

    const load = useCallback(async () => {
        try {
            const data = await call("settings");
            const next = (data?.settings ?? null) as EmailSettings | null;
            setSettings(next);
            setForm({
                domain: next?.sendingDomain || "",
                senderName: next?.senderName || "",
                senderEmail: next?.senderEmail || "",
                senderReplyTo: next?.senderReplyTo || "",
            });
        } catch (error) {
            setMessage({ text: error instanceof Error ? error.message : "Couldn't load your email settings.", error: true });
        }
    }, [call]);

    useEffect(() => {
        // Fetching on open is the point of this effect.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        load();
    }, [load]);

    function change(e: ChangeEvent<HTMLInputElement>) {
        const { name, value } = e.target;
        setForm((prev) => ({ ...prev, [name]: value }));
    }

    async function run(step: "connect" | "verify" | "save") {
        setBusy(step);
        setMessage(null);
        try {
            if (step === "connect") {
                const domain = normaliseDomain(form.domain);
                if (!domain) throw new Error("Enter your company domain first.");
                await call("create", { domain });
                setMessage({ text: "Domain added. Add the DNS records below, then click Verify.", error: false });
            } else if (step === "verify") {
                const data = await call("verify", {});
                setMessage(
                    data?.verified
                        ? { text: "Domain verified. Now save your sender details.", error: false }
                        : data?.domain?.status === "pending"
                          ? {
                                text: "Resend is checking your DNS records. This usually takes a minute or two: click Verify again shortly.",
                                error: false,
                            }
                          : { text: "Not verified yet. Finish adding the DNS records and try again.", error: true }
                );
            } else {
                await call("save-sender", {
                    senderName: form.senderName.trim(),
                    senderEmail: form.senderEmail.trim().toLowerCase(),
                    senderReplyTo: form.senderReplyTo.trim().toLowerCase(),
                });
                setMessage({ text: "Sender details saved.", error: false });
            }
            await load();
        } catch (error) {
            setMessage({ text: error instanceof Error ? error.message : "Something went wrong. Try again.", error: true });
        } finally {
            setBusy(null);
        }
    }

    const verified = settings?.sendingDomainStatus?.toLowerCase() === "verified";

    return (
        <div className={styles.form}>
            <dl className={styles.resendFacts}>
                <div>
                    <dt>Domain</dt>
                    <dd>{settings ? settings.sendingDomain || "None yet" : "Loading…"}</dd>
                </div>
                <div>
                    <dt>Status</dt>
                    <dd className={verified ? styles.factGood : undefined}>
                        {settings ? domainStatus(settings.sendingDomainStatus) : "…"}
                    </dd>
                </div>
                <div>
                    <dt>Ready to send</dt>
                    <dd className={settings?.ready ? styles.factGood : undefined}>
                        {settings ? (settings.ready ? "Yes" : "Not yet") : "…"}
                    </dd>
                </div>
            </dl>

            <ol>
                <li>Enter your company domain and click Add domain.</li>
                <li>Add the DNS records shown below where your domain is managed, then click Verify.</li>
                <li>Save a sender email on that domain.</li>
            </ol>

            <div className={styles.field}>
                <label htmlFor="resend-domain">Company domain</label>
                <div className={styles.inlineField}>
                    <input id="resend-domain" name="domain" value={form.domain} onChange={change} placeholder="yourcompany.com" autoComplete="off" />
                    <button type="button" className={styles.button} onClick={() => run("connect")} disabled={!!busy}>
                        {busy === "connect" ? "Adding…" : "Add domain"}
                    </button>
                    <button
                        type="button"
                        className={styles.button}
                        onClick={() => run("verify")}
                        disabled={!!busy || !settings?.resendDomainId}
                    >
                        {busy === "verify" ? "Verifying…" : "Verify"}
                    </button>
                </div>
            </div>

            {settings?.sendingDomainRecords?.length ? (
                <div className={styles.field}>
                    <label>DNS records to add</label>
                    <Records records={settings.sendingDomainRecords} />
                </div>
            ) : null}

            <div className={styles.fieldGrid}>
                <div className={styles.field}>
                    <label htmlFor="resend-sender-name">Sender name</label>
                    <input id="resend-sender-name" name="senderName" value={form.senderName} onChange={change} placeholder="Your company" />
                </div>
                <div className={styles.field}>
                    <label htmlFor="resend-sender-email">Sender email</label>
                    <input id="resend-sender-email" name="senderEmail" type="email" value={form.senderEmail} onChange={change} placeholder="support@yourcompany.com" />
                </div>
                <div className={styles.field}>
                    <label htmlFor="resend-reply-to">Reply-to email</label>
                    <input id="resend-reply-to" name="senderReplyTo" type="email" value={form.senderReplyTo} onChange={change} placeholder="support@yourcompany.com" />
                </div>
            </div>

            {settings?.replyDomain ? (
                <div className={styles.field}>
                    <label>Customer replies</label>
                    <p className={styles.fieldNote}>
                        Add this record so replies land in your Cobrai inbox. It only applies to <b>{settings.replyDomain}</b>, so
                        your normal email on {settings.sendingDomain} keeps working.
                        {settings.repliesTo ? <> Replies currently go to <b>{settings.repliesTo}</b>.</> : null}
                    </p>
                    {settings.replyDomainRecords?.length ? <Records records={settings.replyDomainRecords} withPriority /> : null}
                </div>
            ) : null}

            {message ? (
                <p className={message.error ? styles.panelError : styles.panelSuccess} role={message.error ? "alert" : "status"}>
                    {message.text}
                </p>
            ) : null}

            <div className={styles.panelActions}>
                <button type="button" className={styles.buttonPrimary} onClick={() => run("save")} disabled={!!busy}>
                    {busy === "save" ? "Saving…" : "Save sender"}
                </button>
            </div>
        </div>
    );
}
