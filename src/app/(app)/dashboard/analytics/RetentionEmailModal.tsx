"use client";

import { useEffect, useId, useRef } from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { Link2, Plus, X } from "lucide-react";
import styles from "./retentionEmail.module.css";

const MAX_MESSAGE = 2000;

export type RetentionEmailDraft = {
    subject: string;
    message: string;
    ctaEnabled: boolean;
    ctaText: string;
    ctaLink: string;
};

/** Compose window for one retention email. Render it only while it's open. */
export default function RetentionEmailModal({
    name,
    to,
    context,
    from,
    senderReady,
    draft,
    note,
    error,
    sending,
    onChange,
    onClose,
    onSend,
}: {
    name: string;
    to: string | null;
    /** Why this account is in the queue, e.g. "Billing recovery · £219.00". */
    context: string;
    from: string;
    /** False once we know the sending domain isn't verified. */
    senderReady: boolean;
    draft: RetentionEmailDraft;
    note: string | null;
    error: string | null;
    sending: boolean;
    onChange: (change: Partial<RetentionEmailDraft>) => void;
    onClose: () => void;
    onSend: () => void;
}) {
    const id = useId();
    const panelRef = useRef<HTMLDivElement>(null);
    const closeRef = useRef(onClose);

    useEffect(() => {
        closeRef.current = onClose;
    }, [onClose]);

    useEffect(() => {
        const previous = document.activeElement as HTMLElement | null;
        const panel = panelRef.current;
        panel?.focus();

        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                closeRef.current();
                return;
            }
            if (event.key !== "Tab" || !panel) return;

            const items = panel.querySelectorAll<HTMLElement>("a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled)");
            const first = items[0];
            const last = items[items.length - 1];
            if (!first) return;

            const active = document.activeElement;
            if (event.shiftKey && (active === first || active === panel)) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && active === last) {
                event.preventDefault();
                first.focus();
            }
        };

        window.addEventListener("keydown", onKey);
        return () => {
            window.removeEventListener("keydown", onKey);
            previous?.focus?.();
        };
    }, []);

    return createPortal(
        <div className={styles.overlay} onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
            <div ref={panelRef} className={styles.panel} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} tabIndex={-1}>
                <header className={styles.head}>
                    <div className={styles.headText}>
                        <h2 id={`${id}-title`}>Email {name}</h2>
                        <p>{context}</p>
                    </div>
                    <button type="button" className={styles.iconButton} onClick={onClose} disabled={sending} aria-label="Close">
                        <X size={16} strokeWidth={1.8} aria-hidden="true" />
                    </button>
                </header>

                <div className={styles.body}>
                    <div className={styles.compose}>
                        <div className={styles.row}>
                            <span className={styles.rowLabel}>From</span>
                            <span className={styles.rowValue}>{from}</span>
                        </div>
                        <div className={styles.row}>
                            <span className={styles.rowLabel}>To</span>
                            <span className={styles.rowValue}>{to || "No email on this account"}</span>
                        </div>
                        <div className={styles.row}>
                            <label className={styles.rowLabel} htmlFor={`${id}-subject`}>Subject</label>
                            <input
                                id={`${id}-subject`}
                                className={styles.subject}
                                value={draft.subject}
                                onChange={(event) => onChange({ subject: event.target.value })}
                                disabled={sending}
                            />
                        </div>
                        <textarea
                            className={styles.message}
                            aria-label="Message"
                            value={draft.message}
                            onChange={(event) => onChange({ message: event.target.value })}
                            disabled={sending}
                            maxLength={MAX_MESSAGE}
                        />
                        <div className={styles.meta}>
                            <span className={styles.note} role="status">
                                {note ? (
                                    <>
                                        <Link2 size={13} strokeWidth={1.8} aria-hidden="true" />
                                        {note}
                                    </>
                                ) : null}
                            </span>
                            <span className={styles.count}>
                                {draft.message.length.toLocaleString()} / {MAX_MESSAGE.toLocaleString()}
                            </span>
                        </div>
                    </div>

                    {draft.ctaEnabled ? (
                        <section className={styles.cta} aria-label="Button">
                            <div className={styles.ctaHead}>
                                <h3>Button</h3>
                                <button type="button" className={styles.textButton} onClick={() => onChange({ ctaEnabled: false })} disabled={sending}>
                                    Remove
                                </button>
                            </div>
                            <div className={styles.ctaFields}>
                                <label className={styles.field}>
                                    <span>Label</span>
                                    <input
                                        autoFocus
                                        value={draft.ctaText}
                                        onChange={(event) => onChange({ ctaText: event.target.value })}
                                        placeholder="Book a call"
                                        maxLength={60}
                                        disabled={sending}
                                    />
                                </label>
                                <label className={styles.field}>
                                    <span>Link</span>
                                    <input
                                        type="url"
                                        value={draft.ctaLink}
                                        onChange={(event) => onChange({ ctaLink: event.target.value })}
                                        placeholder="https://"
                                        disabled={sending}
                                    />
                                </label>
                            </div>
                        </section>
                    ) : (
                        <button type="button" className={styles.addButton} onClick={() => onChange({ ctaEnabled: true })} disabled={sending}>
                            <Plus size={14} strokeWidth={1.8} aria-hidden="true" />
                            Add a button
                        </button>
                    )}
                </div>

                {!senderReady || error ? (
                    <div className={styles.alerts}>
                        {!senderReady ? (
                            <p className={styles.notice}>
                                Your sending domain isn&apos;t verified yet. <Link href="/dashboard/settings?tab=Integration">Verify domain</Link>
                            </p>
                        ) : null}
                        {error ? <p className={styles.error} role="alert">{error}</p> : null}
                    </div>
                ) : null}

                <footer className={styles.foot}>
                    <button type="button" className={styles.secondary} onClick={onClose} disabled={sending}>
                        Cancel
                    </button>
                    <button type="button" className={styles.primary} onClick={onSend} disabled={sending}>
                        {sending ? "Sending…" : "Send email"}
                    </button>
                </footer>
            </div>
        </div>,
        document.body
    );
}
