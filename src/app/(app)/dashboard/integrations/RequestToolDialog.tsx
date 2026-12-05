"use client";

import { useState, type FormEvent } from "react";
import { Modal } from "./Modal";
import styles from "./integrations.module.css";

export function RequestToolDialog(props: {
    /** What the customer was searching for, if anything. */
    initialTool: string;
    busy: boolean;
    error: string | null;
    onClose: () => void;
    onSubmit: (tool: string, reason: string) => void;
}) {
    const [tool, setTool] = useState(props.initialTool);
    const [reason, setReason] = useState("");
    const name = tool.trim();

    function submit(e: FormEvent) {
        e.preventDefault();
        if (name) props.onSubmit(name, reason.trim());
    }

    return (
        <Modal label="Request a tool" onClose={props.onClose}>
            <div className={styles.pickerHead}>
                <h2>Request a tool</h2>
                <p>Tell us what you use and we&apos;ll reply by email.</p>
            </div>
            <form className={styles.form} onSubmit={submit}>
                <div className={styles.field}>
                    <label htmlFor="request-tool">Which tool?</label>
                    <input
                        id="request-tool"
                        type="text"
                        required
                        maxLength={80}
                        autoComplete="off"
                        placeholder="For example, Salesforce"
                        value={tool}
                        onChange={(e) => setTool(e.target.value)}
                    />
                </div>
                <div className={styles.field}>
                    <label htmlFor="request-reason">What would you use it for? (optional)</label>
                    <textarea
                        id="request-reason"
                        rows={3}
                        maxLength={1000}
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                    />
                </div>
                {props.error ? <p className={styles.dialogError} role="alert">{props.error}</p> : null}
                <div className={styles.dialogActions}>
                    <button type="button" className={styles.button} onClick={props.onClose} disabled={props.busy}>Cancel</button>
                    <button type="submit" className={styles.buttonPrimary} disabled={props.busy || !name}>
                        {props.busy ? "Sending…" : "Send request"}
                    </button>
                </div>
            </form>
        </Modal>
    );
}
