"use client";

import { useEffect, useRef, useState } from "react";
import { Send, X } from "lucide-react";
import ReplyEditor, { type ReplyEditorHandle } from "./ReplyEditor";
import { isValidEmail } from "@/lib/inbox";
import styles from "./inbox.module.css";

export type ComposeResult = {
    threadKey: string;
    status: "sent" | "failed";
    notice: string | null;
    account: { id: string; name: string } | null;
};

/** "Compose" in the Inbox: a new email to any address, optionally added to Accounts. */
export default function ComposeDialog({
    getToken,
    onClose,
    onSent,
}: {
    getToken: () => Promise<string>;
    onClose: () => void;
    onSent: (result: ComposeResult) => void;
}) {
    const [to, setTo] = useState("");
    const [name, setName] = useState("");
    const [subject, setSubject] = useState("");
    const [content, setContent] = useState({ text: "", html: "" });
    const [addToAccounts, setAddToAccounts] = useState(false);
    const [sending, setSending] = useState(false);
    const [error, setError] = useState("");
    const editorRef = useRef<ReplyEditorHandle>(null);
    const toRef = useRef<HTMLInputElement>(null);

    useEffect(() => {
        toRef.current?.focus();
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape" && !sending) onClose();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose, sending]);

    const address = to.trim().toLowerCase();

    async function send() {
        if (sending) return;
        if (!isValidEmail(address)) return setError("Enter a valid email address.");
        if (!subject.trim()) return setError("Add a subject.");
        if (!content.text.trim()) return setError("Add a message before sending.");
        setSending(true);
        setError("");
        try {
            const token = await getToken();
            const res = await fetch("/api/inbox/compose", {
                method: "POST",
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                body: JSON.stringify({
                    to: address,
                    name: name.trim() || null,
                    subject: subject.trim(),
                    body: content.text,
                    html: content.html || null,
                    addToAccounts,
                }),
            });
            const json = (await res.json().catch(() => null)) as (Partial<ComposeResult> & { error?: string }) | null;
            if (!res.ok || !json?.threadKey) throw new Error(json?.error || "Could not send the email.");
            onSent({
                threadKey: json.threadKey,
                status: json.status === "sent" ? "sent" : "failed",
                notice: json.notice ?? null,
                account: json.account ?? null,
            });
        } catch (err) {
            setError(err instanceof Error ? err.message : "Could not send the email.");
            setSending(false);
        }
    }

    return (
        <div
            className={styles.composeOverlay}
            onMouseDown={(event) => {
                if (event.target === event.currentTarget && !sending) onClose();
            }}
        >
            <div className={styles.composeDialog} role="dialog" aria-modal="true" aria-labelledby="compose-title">
                <div className={styles.composeDialogHead}>
                    <h2 id="compose-title">New email</h2>
                    <button type="button" className={styles.iconButton} onClick={onClose} aria-label="Close" disabled={sending}>
                        <X size={16} strokeWidth={1.8} aria-hidden="true" />
                    </button>
                </div>

                {error ? (
                    <p className={`${styles.notice} ${styles.notice_error}`} role="alert">
                        {error}
                    </p>
                ) : null}

                <div className={styles.composeBox}>
                    <label className={styles.composeField}>
                        <span>To</span>
                        <input
                            ref={toRef}
                            type="email"
                            value={to}
                            onChange={(event) => setTo(event.target.value)}
                            placeholder="name@company.com"
                            aria-label="To"
                            autoComplete="off"
                            maxLength={254}
                        />
                    </label>
                    <label className={styles.composeField}>
                        <span>Name</span>
                        <input
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                            placeholder="Their name or company (optional)"
                            aria-label="Name"
                            maxLength={120}
                        />
                    </label>
                    <label className={styles.composeField}>
                        <span>Subject</span>
                        <input
                            value={subject}
                            onChange={(event) => setSubject(event.target.value)}
                            placeholder="Subject"
                            aria-label="Subject"
                            maxLength={180}
                        />
                    </label>
                    <ReplyEditor
                        ref={editorRef}
                        placeholder="Write your email…"
                        onChange={setContent}
                        onSubmit={() => void send()}
                        footer={
                            <>
                                <label className={styles.composeCheck}>
                                    <input
                                        type="checkbox"
                                        checked={addToAccounts}
                                        onChange={(event) => setAddToAccounts(event.target.checked)}
                                    />
                                    Add to Accounts
                                </label>
                                <button
                                    type="button"
                                    className={styles.buttonPrimary}
                                    onClick={() => void send()}
                                    disabled={sending}
                                >
                                    <Send size={13} strokeWidth={1.8} aria-hidden="true" />
                                    {sending ? "Sending…" : "Send"}
                                </button>
                            </>
                        }
                    />
                </div>
                <p className={styles.composeDialogHint}>
                    Sent from your verified domain. Replies come back to this Inbox. ⌘ + Enter to send.
                </p>
            </div>
        </div>
    );
}
