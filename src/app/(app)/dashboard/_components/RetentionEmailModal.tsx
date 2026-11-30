"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { ArrowUp, Link2, Plus, Undo2, X } from "lucide-react";
import type { ClaudeDraft } from "@/lib/emailDraftClient";
import ClaudeMark from "../analytics/ClaudeMark";
import styles from "./retentionEmail.module.css";

const MAX_MESSAGE = 2000;

export type RetentionEmailDraft = {
    subject: string;
    message: string;
    ctaEnabled: boolean;
    ctaText: string;
    ctaLink: string;
};

type Turn = { role: "user" | "claude" | "error"; text: string };

const FIRST_DRAFT = "Write this email for me.";
const STARTERS = [
    { label: "Write it for me", instruction: FIRST_DRAFT },
    { label: "Keep it short", instruction: "Write this email in under 50 words." },
    { label: "Offer a quick call", instruction: "Write this email and offer a 15-minute call." },
];
const CHANGES = ["Make it shorter", "Make it warmer", "Make it more direct", "Try another version"];

/** Compose window for one retention email, with Claude. Render it only while it's open. */
export default function RetentionEmailModal({
    name,
    to,
    opportunity,
    value,
    reason,
    from,
    senderReady,
    draft,
    note,
    error,
    sending,
    onChange,
    onWrite,
    onClose,
    onSend,
}: {
    name: string;
    to: string | null;
    opportunity: string;
    value: string;
    /** Why this account is in the queue. Shown to the user, never to the customer. */
    reason: string;
    from: string;
    /** False once we know the sending domain isn't verified. */
    senderReady: boolean;
    draft: RetentionEmailDraft;
    note: string | null;
    error: string | null;
    sending: boolean;
    onChange: (change: Partial<RetentionEmailDraft>) => void;
    /** Asks Claude for a new version. `earlier` are the requests already applied. */
    onWrite: (instruction: string, earlier: string[]) => Promise<ClaudeDraft>;
    onClose: () => void;
    onSend: () => void;
}) {
    const id = useId();
    const panelRef = useRef<HTMLDivElement>(null);
    const threadRef = useRef<HTMLDivElement>(null);
    const subjectRef = useRef<HTMLTextAreaElement>(null);
    const closeRef = useRef(onClose);
    const aliveRef = useRef(true);

    const [turns, setTurns] = useState<Turn[]>([]);
    const [prompt, setPrompt] = useState("");
    const [writing, setWriting] = useState(false);
    const [previous, setPrevious] = useState<Array<{ subject: string; message: string }>>([]);

    const hasWritten = turns.some((turn) => turn.role === "claude");
    const busy = sending || writing;

    useEffect(() => {
        closeRef.current = onClose;
    }, [onClose]);

    useEffect(() => {
        aliveRef.current = true;
        const before = document.activeElement as HTMLElement | null;
        const panel = panelRef.current;
        panel?.focus();

        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                closeRef.current();
                return;
            }
            if (event.key !== "Tab" || !panel) return;

            const items = panel.querySelectorAll<HTMLElement>(
                "a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled)"
            );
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
            aliveRef.current = false;
            window.removeEventListener("keydown", onKey);
            before?.focus?.();
        };
    }, []);

    useEffect(() => {
        const thread = threadRef.current;
        if (thread) thread.scrollTop = thread.scrollHeight;
    }, [turns, writing]);

    // Long subjects wrap instead of being cut off.
    useEffect(() => {
        const el = subjectRef.current;
        if (!el) return;
        const fit = () => {
            el.style.height = "auto";
            el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
        };
        fit();
        window.addEventListener("resize", fit);
        return () => window.removeEventListener("resize", fit);
    }, [draft.subject]);

    async function write(instruction: string) {
        const text = instruction.trim();
        if (!text || busy) return;

        const earlier = turns.filter((turn) => turn.role === "user").map((turn) => turn.text).slice(-6);
        const current = { subject: draft.subject, message: draft.message };

        setTurns((all) => [...all, { role: "user", text }]);
        setPrompt("");
        setWriting(true);

        try {
            const result = await onWrite(text, earlier);
            // Closed while Claude was writing: this may be another account's window now.
            if (!aliveRef.current) return;
            setPrevious((all) => [...all, current]);
            onChange({ subject: result.subject, message: result.message });
            setTurns((all) => [...all, { role: "claude", text: result.note || "Here's a new version." }]);
        } catch (e) {
            if (!aliveRef.current) return;
            setTurns((all) => [
                ...all,
                { role: "error", text: e instanceof Error ? e.message : "Claude could not write that right now." },
            ]);
        } finally {
            if (aliveRef.current) setWriting(false);
        }
    }

    function undo() {
        const last = previous[previous.length - 1];
        if (!last) return;
        setPrevious((all) => all.slice(0, -1));
        onChange(last);
    }

    return createPortal(
        <div className={styles.overlay} onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
            <div
                ref={panelRef}
                className={styles.panel}
                role="dialog"
                aria-modal="true"
                aria-labelledby={`${id}-title`}
                tabIndex={-1}
            >
                <button type="button" className={styles.close} onClick={onClose} disabled={sending} aria-label="Close">
                    <X size={17} strokeWidth={1.7} aria-hidden="true" />
                </button>

                <div className={styles.columns}>
                    <aside className={styles.claude} aria-label="Claude">
                        <div className={styles.claudeHead}>
                            <ClaudeMark size={22} />
                            <h2 id={`${id}-title`}>Write to {name}</h2>
                            <p className={styles.context}>
                                {opportunity} <span aria-hidden="true">·</span> {value}
                            </p>
                            {reason ? <p className={styles.reason}>{reason}</p> : null}
                        </div>

                        <div className={styles.thread} ref={threadRef} aria-live="polite">
                            {turns.map((turn, index) => (
                                <p key={index} className={styles[`turn_${turn.role}`]}>
                                    {turn.text}
                                </p>
                            ))}
                            {writing ? (
                                <p className={styles.thinking}>
                                    <ClaudeMark size={14} className={styles.spin} />
                                    Writing…
                                </p>
                            ) : null}
                        </div>

                        <div className={styles.ask}>
                            {!writing ? (
                                <div className={styles.chips}>
                                    {hasWritten
                                        ? CHANGES.map((label) => (
                                              <button key={label} type="button" onClick={() => void write(label)} disabled={busy}>
                                                  {label}
                                              </button>
                                          ))
                                        : STARTERS.map(({ label, instruction }, index) => (
                                              <button
                                                  key={label}
                                                  type="button"
                                                  className={index === 0 ? styles.chipMain : undefined}
                                                  onClick={() => void write(instruction)}
                                                  disabled={busy}
                                              >
                                                  {label}
                                              </button>
                                          ))}
                                </div>
                            ) : null}

                            <form
                                className={styles.composer}
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    void write(prompt);
                                }}
                            >
                                <textarea
                                    value={prompt}
                                    onChange={(event) => setPrompt(event.target.value)}
                                    onKeyDown={(event) => {
                                        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                                            event.preventDefault();
                                            void write(prompt);
                                        }
                                    }}
                                    placeholder={hasWritten ? "Ask for a change…" : "Tell Claude what to say…"}
                                    aria-label="Message to Claude"
                                    rows={2}
                                    maxLength={500}
                                    disabled={busy}
                                />
                                <button type="submit" disabled={!prompt.trim() || busy} aria-label="Ask Claude">
                                    <ArrowUp size={16} strokeWidth={2.2} aria-hidden="true" />
                                </button>
                            </form>
                            <p className={styles.disclaimer}>Claude can make mistakes. Check before sending.</p>
                        </div>
                    </aside>

                    <section className={styles.letter} aria-label="Email" aria-busy={writing}>
                        <div className={styles.paper}>
                            <dl className={styles.addresses}>
                                <div>
                                    <dt>To</dt>
                                    <dd>{to || "No email on this account"}</dd>
                                </div>
                                <div>
                                    <dt>From</dt>
                                    <dd>{from}</dd>
                                </div>
                            </dl>

                            <textarea
                                ref={subjectRef}
                                className={styles.subject}
                                aria-label="Subject"
                                placeholder="Subject"
                                rows={1}
                                value={draft.subject}
                                onChange={(event) => onChange({ subject: event.target.value.replace(/[\r\n]+/g, " ") })}
                                onKeyDown={(event) => {
                                    if (event.key === "Enter") event.preventDefault();
                                }}
                                disabled={busy}
                                maxLength={180}
                            />

                            <textarea
                                className={`${styles.message} ${writing ? styles.messageWriting : ""}`}
                                aria-label="Message"
                                placeholder="Write your message, or ask Claude."
                                value={draft.message}
                                onChange={(event) => onChange({ message: event.target.value })}
                                disabled={busy}
                                maxLength={MAX_MESSAGE}
                            />

                            {draft.ctaEnabled ? (
                                <div className={styles.cta}>
                                    <input
                                        autoFocus
                                        aria-label="Button label"
                                        value={draft.ctaText}
                                        onChange={(event) => onChange({ ctaText: event.target.value })}
                                        placeholder="Button label"
                                        maxLength={60}
                                        disabled={busy}
                                    />
                                    <input
                                        type="url"
                                        aria-label="Button link"
                                        value={draft.ctaLink}
                                        onChange={(event) => onChange({ ctaLink: event.target.value })}
                                        placeholder="https://"
                                        disabled={busy}
                                    />
                                    <button
                                        type="button"
                                        className={styles.quiet}
                                        onClick={() => onChange({ ctaEnabled: false })}
                                        disabled={busy}
                                        aria-label="Remove button"
                                    >
                                        <X size={14} strokeWidth={1.8} aria-hidden="true" />
                                    </button>
                                </div>
                            ) : null}
                        </div>

                        <div className={styles.bar}>
                            {note ? (
                                <p className={styles.note} role="status">
                                    <Link2 size={13} strokeWidth={1.8} aria-hidden="true" />
                                    {note}
                                </p>
                            ) : null}
                            {!senderReady ? (
                                <p className={styles.notice}>
                                    Your sending domain isn&apos;t verified yet.{" "}
                                    <Link href="/dashboard/settings?tab=Integration">Verify domain</Link>
                                </p>
                            ) : null}
                            {error ? (
                                <p className={styles.error} role="alert">
                                    {error}
                                </p>
                            ) : null}

                            <div className={styles.actions}>
                                {!draft.ctaEnabled ? (
                                    <button
                                        type="button"
                                        className={styles.quiet}
                                        onClick={() => onChange({ ctaEnabled: true })}
                                        disabled={busy}
                                    >
                                        <Plus size={14} strokeWidth={1.8} aria-hidden="true" />
                                        Button
                                    </button>
                                ) : null}
                                {previous.length ? (
                                    <button type="button" className={styles.quiet} onClick={undo} disabled={busy}>
                                        <Undo2 size={14} strokeWidth={1.8} aria-hidden="true" />
                                        Undo
                                    </button>
                                ) : null}
                                <span className={styles.space} />
                                {draft.message.length > MAX_MESSAGE * 0.8 ? (
                                    <span className={styles.count}>
                                        {draft.message.length} / {MAX_MESSAGE}
                                    </span>
                                ) : null}
                                <button type="button" className={styles.send} onClick={onSend} disabled={busy || !to}>
                                    {sending ? "Sending…" : "Send email"}
                                </button>
                            </div>
                        </div>
                    </section>
                </div>
            </div>
        </div>,
        document.body
    );
}
