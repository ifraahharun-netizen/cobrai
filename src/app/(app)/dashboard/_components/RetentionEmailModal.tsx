"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { ArrowUp, CreditCard, Eye, Link2, Pencil, Plus, TextQuote, Undo2, X } from "lucide-react";
import type { ClaudeDraft } from "@/lib/emailDraftClient";
import ClaudeMark from "../analytics/ClaudeMark";
import {
    BUTTON_COLORS,
    MAX_BUTTONS,
    MAX_BUTTON_TEXT,
    MAX_FOOTER,
    defaultFooter,
    emailHtml,
    parseEmailButton,
} from "@/lib/emailCta";
import { withCardUpdateLink, withoutCardUpdateLink } from "@/lib/stripe-connect/cardUpdate";
import { extrasToSend, type EmailExtrasState } from "./useEmailExtras";
import styles from "./retentionEmail.module.css";

const MAX_MESSAGE = 2000;

export type RetentionEmailDraft = {
    subject: string;
    message: string;
};

type Turn = { role: "user" | "claude" | "error"; text: string };

const FIRST_DRAFT = "Write this email for me.";
const PRESETS = ["Book a call", "View your account", "Contact us"];

/** Side panel for one retention email, with Claude. Render it only while it's open. */
export default function RetentionEmailModal({
    name,
    to,
    opportunity,
    value,
    from,
    companyName,
    senderReady,
    draft,
    extras,
    cardLink,
    note,
    error,
    sending,
    onChange,
    onExtras,
    onWrite,
    onClose,
    onSend,
}: {
    name: string;
    to: string | null;
    opportunity: string;
    value: string;
    from: string;
    companyName: string;
    /** False once we know the sending domain isn't verified. */
    senderReady: boolean;
    draft: RetentionEmailDraft;
    extras: EmailExtrasState;
    /** The card update link, once known, on payment emails. */
    cardLink: string | null;
    note: string | null;
    error: string | null;
    sending: boolean;
    onChange: (change: Partial<RetentionEmailDraft>) => void;
    onExtras: (extras: EmailExtrasState) => void;
    /** Asks Claude for a new version. `earlier` are the requests already applied. */
    onWrite: (instruction: string, earlier: string[]) => Promise<ClaudeDraft>;
    onClose: () => void;
    onSend: () => void;
}) {
    const id = useId();
    const panelRef = useRef<HTMLDivElement>(null);
    const subjectRef = useRef<HTMLTextAreaElement>(null);
    const messageRef = useRef<HTMLTextAreaElement>(null);
    const closeRef = useRef(onClose);
    const aliveRef = useRef(true);

    const [turns, setTurns] = useState<Turn[]>([]);
    const [prompt, setPrompt] = useState("");
    const [writing, setWriting] = useState(false);
    const [preview, setPreview] = useState(false);
    /** The small card open above Claude's box: a button's id, the + menu or the footer. */
    const [pop, setPop] = useState<number | "menu" | "footer" | null>(null);
    const popRef = useRef<HTMLDivElement>(null);
    const popOpenRef = useRef(false);
    const nextId = useRef(1);
    const [previous, setPrevious] = useState<Array<{ subject: string; message: string }>>([]);

    const hasWritten = turns.some((turn) => turn.role === "claude");
    const busy = sending || writing;

    useEffect(() => {
        closeRef.current = onClose;
    }, [onClose]);

    useEffect(() => {
        popOpenRef.current = pop !== null;
        if (pop === null) return;
        const onDown = (event: MouseEvent) => {
            const target = event.target as Element | null;
            if (popRef.current?.contains(target) || target?.closest("[data-pop]")) return;
            setPop(null);
        };
        window.addEventListener("mousedown", onDown);
        return () => window.removeEventListener("mousedown", onDown);
    }, [pop]);

    useEffect(() => {
        aliveRef.current = true;
        const before = document.activeElement as HTMLElement | null;
        const panel = panelRef.current;
        panel?.focus();

        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                // First Escape closes the small card, the next one the window.
                if (popOpenRef.current) setPop(null);
                else closeRef.current();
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

    // Both grow with their text, so the letter scrolls as one page.
    useEffect(() => {
        const fit = () => {
            for (const el of [subjectRef.current, messageRef.current]) {
                if (!el) continue;
                el.style.height = "auto";
                el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
            }
        };
        fit();
        window.addEventListener("resize", fit);
        return () => window.removeEventListener("resize", fit);
    }, [draft.subject, draft.message, preview]);

    async function write(instruction: string) {
        const text = instruction.trim();
        if (!text || busy) return;

        const earlier = turns.filter((turn) => turn.role === "user").map((turn) => turn.text).slice(-6);
        const current = { subject: draft.subject, message: draft.message };

        setTurns((all) => [...all, { role: "user", text }]);
        setPrompt("");
        setPop(null);
        setPreview(false);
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

    function addButton(text: string) {
        if (extras.buttons.length >= MAX_BUTTONS) return;
        const buttonId = nextId.current++;
        onExtras({ ...extras, buttons: [...extras.buttons, { id: buttonId, text, url: "" }] });
        setPop(buttonId);
    }

    const cardButton = cardLink ? extras.buttons.find((button) => button.url === cardLink) : undefined;

    /** Moves the card link out of the message and onto a button, first in line. */
    function addCardButton() {
        if (!cardLink || cardButton || extras.buttons.length >= MAX_BUTTONS) return;
        onExtras({
            ...extras,
            buttons: [{ id: nextId.current++, text: "Update your card", url: cardLink }, ...extras.buttons],
        });
        onChange({ message: withoutCardUpdateLink(draft.message, cardLink) });
        setPop(null);
    }

    function removeButton(buttonId: number) {
        setPop(null);
        const removed = extras.buttons.find((button) => button.id === buttonId);
        onExtras({ ...extras, buttons: extras.buttons.filter((button) => button.id !== buttonId) });
        // The customer still needs a way to update their card.
        if (cardLink && removed?.url === cardLink) onChange({ message: withCardUpdateLink(draft.message, cardLink) });
    }

    function editButton(buttonId: number, change: { text?: string; url?: string }) {
        onExtras({
            ...extras,
            buttons: extras.buttons.map((button) => (button.id === buttonId ? { ...button, ...change } : button)),
        });
    }

    const footerText = extras.footerText ?? defaultFooter(companyName);

    /** Exactly what is sent. Buttons still missing a link are shown without one. */
    function previewHtml() {
        const toSend = extrasToSend(extras, companyName);
        const buttons = toSend.buttons
            .filter((button) => button.text)
            .map((button) => parseEmailButton(button).value ?? { text: button.text, url: "#" });
        return emailHtml(draft.message, { ...toSend, buttons });
    }

    function undo() {
        const last = previous[previous.length - 1];
        if (!last) return;
        setPrevious((all) => all.slice(0, -1));
        // With a card button, the link stays off the message.
        onChange(cardButton && cardLink ? { ...last, message: withoutCardUpdateLink(last.message, cardLink) } : last);
    }

    const openButton = typeof pop === "number" ? extras.buttons.find((button) => button.id === pop) : undefined;
    const lastTurn = turns[turns.length - 1];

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
                <header className={styles.head}>
                    <button type="button" className={styles.icon} onClick={onClose} disabled={sending} aria-label="Close">
                        <X size={18} strokeWidth={1.6} aria-hidden="true" />
                    </button>
                    <div className={styles.titles}>
                        <h2 id={`${id}-title`}>Write to {name}</h2>
                        <p>
                            {opportunity} <span aria-hidden="true">·</span> {value}
                        </p>
                    </div>
                    <button type="button" className={styles.send} onClick={onSend} disabled={busy || !to}>
                        {sending ? "Sending…" : "Send"}
                    </button>
                </header>

                <div className={styles.desk}>
                    <section className={styles.paper} aria-label="Email" aria-busy={writing}>
                        <p className={styles.to}>
                            To {to || "no email on this account"}
                            <span className={styles.srOnly}>, from {from}</span>
                        </p>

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

                        {preview ? (
                            <iframe
                                className={styles.preview}
                                title="Email preview"
                                sandbox=""
                                srcDoc={`<!doctype html><meta charset="utf-8"><body style="margin:0;padding:4px 0">${previewHtml()}</body>`}
                            />
                        ) : (
                            <>
                                <textarea
                                    ref={messageRef}
                                    className={`${styles.message} ${writing ? styles.messageWriting : ""}`}
                                    aria-label="Message"
                                    placeholder="Write your message, or ask Claude."
                                    value={draft.message}
                                    onChange={(event) => onChange({ message: event.target.value })}
                                    disabled={busy}
                                    maxLength={MAX_MESSAGE}
                                />

                                {extras.buttons.length ? (
                                    <div className={styles.ctas}>
                                        {extras.buttons.map((button, index) => (
                                            <button
                                                key={button.id}
                                                type="button"
                                                data-pop
                                                className={styles.cta}
                                                style={
                                                    index === 0
                                                        ? { background: extras.color, borderColor: extras.color, color: "#ffffff" }
                                                        : { borderColor: extras.color, color: extras.color }
                                                }
                                                onClick={() => setPop(pop === button.id ? null : button.id)}
                                                disabled={busy}
                                                aria-label={`Edit button ${button.text}${button.url ? "" : ", link missing"}`}
                                            >
                                                {button.text || "Button"}
                                                {!button.url ? <span className={styles.missing}>add link</span> : null}
                                            </button>
                                        ))}
                                    </div>
                                ) : null}

                                {extras.footerOn && footerText.trim() ? (
                                    <button
                                        type="button"
                                        data-pop
                                        className={styles.footerText}
                                        onClick={() => setPop(pop === "footer" ? null : "footer")}
                                        disabled={busy}
                                        title="Edit footer"
                                    >
                                        {footerText}
                                    </button>
                                ) : null}
                            </>
                        )}
                    </section>
                </div>

                <section className={styles.claude} aria-label="Claude">
                    {error ? (
                        <p className={styles.error} role="alert">
                            {error}
                        </p>
                    ) : null}

                    <div className={styles.reply} aria-live="polite">
                        {writing ? (
                            <p>
                                <ClaudeMark size={15} className={styles.spin} />
                                Writing…
                            </p>
                        ) : lastTurn && lastTurn.role !== "user" ? (
                            <p className={lastTurn.role === "error" ? styles.replyError : undefined}>
                                <ClaudeMark size={15} />
                                <span>
                                    {lastTurn.text}
                                    {previous.length && lastTurn.role === "claude" ? (
                                        <button type="button" className={styles.undo} onClick={undo} disabled={busy}>
                                            Undo
                                        </button>
                                    ) : null}
                                </span>
                            </p>
                        ) : null}
                    </div>

                    <div className={styles.dock}>
                        {pop === "menu" ? (
                            <div className={styles.pop} ref={popRef} role="dialog" aria-label="Add to this email">
                                <div className={styles.popList}>
                                    {extras.buttons.length < MAX_BUTTONS ? (
                                        <>
                                            {cardLink && !cardButton ? (
                                                <button type="button" onClick={addCardButton}>
                                                    <CreditCard size={16} strokeWidth={1.6} aria-hidden="true" />
                                                    “Update your card” button
                                                </button>
                                            ) : null}
                                            {PRESETS.filter((text) => !extras.buttons.some((button) => button.text === text)).map((text) => (
                                                <button key={text} type="button" onClick={() => addButton(text)}>
                                                    <Link2 size={16} strokeWidth={1.6} aria-hidden="true" />
                                                    “{text}” button
                                                </button>
                                            ))}
                                            <hr />
                                        </>
                                    ) : null}
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (!extras.footerOn) onExtras({ ...extras, footerOn: true });
                                            setPop("footer");
                                        }}
                                    >
                                        <TextQuote size={16} strokeWidth={1.6} aria-hidden="true" />
                                        {extras.footerOn ? "Edit footer" : "Add footer"}
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setPreview(!preview);
                                            setPop(null);
                                        }}
                                    >
                                        {preview ? (
                                            <Pencil size={16} strokeWidth={1.6} aria-hidden="true" />
                                        ) : (
                                            <Eye size={16} strokeWidth={1.6} aria-hidden="true" />
                                        )}
                                        {preview ? "Back to editing" : "Preview"}
                                    </button>
                                    {previous.length ? (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                undo();
                                                setPop(null);
                                            }}
                                        >
                                            <Undo2 size={16} strokeWidth={1.6} aria-hidden="true" />
                                            Undo Claude&apos;s change
                                        </button>
                                    ) : null}
                                </div>
                            </div>
                        ) : null}

                        {openButton ? (
                                <div className={styles.pop} ref={popRef} role="dialog" aria-label="Edit button">
                                    <label className={styles.field}>
                                        <span>Label</span>
                                        <input
                                            value={openButton.text}
                                            onChange={(event) => editButton(openButton.id, { text: event.target.value })}
                                            maxLength={MAX_BUTTON_TEXT}
                                        />
                                    </label>
                                    {openButton.url && openButton.url === cardLink ? (
                                        <p className={styles.fixed}>
                                            <CreditCard size={13} strokeWidth={1.8} aria-hidden="true" />
                                            Opens the card update page
                                        </p>
                                    ) : (
                                        <label className={styles.field}>
                                            <span>Link</span>
                                            <input
                                                key={openButton.id}
                                                type="url"
                                                autoFocus
                                                placeholder="https://"
                                                value={openButton.url}
                                                onChange={(event) => editButton(openButton.id, { url: event.target.value })}
                                                onKeyDown={(event) => {
                                                    if (event.key === "Enter") setPop(null);
                                                }}
                                            />
                                        </label>
                                    )}
                                    <div className={styles.popFoot}>
                                        <div className={styles.swatches} role="radiogroup" aria-label="Button colour">
                                            {BUTTON_COLORS.map((option) => (
                                                <button
                                                    key={option.value}
                                                    type="button"
                                                    role="radio"
                                                    aria-checked={extras.color === option.value}
                                                    aria-label={option.name}
                                                    title={option.name}
                                                    style={{ background: option.value }}
                                                    onClick={() => onExtras({ ...extras, color: option.value })}
                                                />
                                            ))}
                                        </div>
                                        <span className={styles.space} />
                                        <button type="button" className={styles.text} onClick={() => removeButton(openButton.id)}>
                                            Remove
                                        </button>
                                        <button type="button" className={styles.done} onClick={() => setPop(null)}>
                                            Done
                                        </button>
                                    </div>
                                </div>
                            ) : null}

                        {pop === "footer" ? (
                                <div className={styles.pop} ref={popRef} role="dialog" aria-label="Edit footer">
                                    <label className={styles.field}>
                                        <span>Footer</span>
                                        <textarea
                                            autoFocus
                                            rows={3}
                                            placeholder="Company name, address, why they're getting this"
                                            value={footerText}
                                            onChange={(event) => onExtras({ ...extras, footerText: event.target.value })}
                                            maxLength={MAX_FOOTER}
                                        />
                                    </label>
                                    <div className={styles.popFoot}>
                                        <span className={styles.space} />
                                        <button
                                            type="button"
                                            className={styles.text}
                                            onClick={() => {
                                                onExtras({ ...extras, footerOn: false });
                                                setPop(null);
                                            }}
                                        >
                                            Remove
                                        </button>
                                        <button type="button" className={styles.done} onClick={() => setPop(null)}>
                                            Done
                                        </button>
                                    </div>
                                </div>
                            ) : null}

                        <form
                            className={styles.composer}
                            onSubmit={(event) => {
                                event.preventDefault();
                                void write(prompt || (hasWritten ? "" : FIRST_DRAFT));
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
                                placeholder={hasWritten ? "Make it shorter, warmer, offer a call…" : "Tell Claude what to say…"}
                                aria-label="Message to Claude"
                                rows={1}
                                maxLength={500}
                                disabled={busy}
                            />
                            <div className={styles.composerBar}>
                                <button
                                    type="button"
                                    data-pop
                                    className={styles.plus}
                                    onClick={() => setPop(pop === "menu" ? null : "menu")}
                                    disabled={busy}
                                    aria-label="Add to this email"
                                    aria-expanded={pop === "menu"}
                                >
                                    <Plus size={18} strokeWidth={1.6} aria-hidden="true" />
                                </button>
                                {preview ? (
                                    <button type="button" className={styles.back} onClick={() => setPreview(false)}>
                                        Back to editing
                                    </button>
                                ) : null}
                                <span className={styles.space} />
                                {!prompt.trim() && !hasWritten ? (
                                    <button type="submit" className={styles.writeIt} disabled={busy}>
                                        Write it for me
                                    </button>
                                ) : (
                                    <button type="submit" className={styles.go} disabled={!prompt.trim() || busy} aria-label="Ask Claude">
                                        <ArrowUp size={17} strokeWidth={2.2} aria-hidden="true" />
                                    </button>
                                )}
                            </div>
                        </form>
                    </div>

                    <p className={styles.fine}>
                        {note ? <span role="status">{note} </span> : null}
                        {!senderReady ? (
                            <span>
                                Verify your domain before sending. <Link href="/dashboard/settings?tab=Integration">Verify</Link>
                            </span>
                        ) : null}
                        {senderReady && !note ? "Claude can make mistakes. Check before sending." : null}
                    </p>
                </section>
            </div>
        </div>,
        document.body
    );
}
