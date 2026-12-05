"use client";

import { useState, type FormEvent } from "react";
import { Modal } from "./Modal";
import styles from "./integrations.module.css";

export function RequestToolDialog(props: {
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
            <form onSubmit={submit}>
                <div className={styles.dialogHeader}>
                    <h2>Request a tool</h2>
                    <p>Tell us which tool you&apos;d like to connect. We&apos;ll reply by email.</p>
                </div>

                <div className={styles.dialogBody}>
                    <div className={styles.dialogField}>
                        <label htmlFor="request-tool">Tool name</label>
                        <input
                            id="request-tool"
                            type="text"
                            required
                            maxLength={80}
                            autoComplete="off"
                            placeholder="e.g. Salesforce"
                            value={tool}
                            onChange={(e) => setTool(e.target.value)}
                        />
                    </div>
                    <div className={styles.dialogField}>
                        <label htmlFor="request-reason">
                            What would you use it for? <span>Optional</span>
                        </label>
                        <textarea
                            id="request-reason"
                            rows={3}
                            maxLength={1000}
                            placeholder="e.g. See renewal dates next to churn risk"
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                        />
                    </div>
                    {props.error ? <p className={styles.dialogError} role="alert">{props.error}</p> : null}
                </div>

                <div className={styles.dialogFooter}>
                    <button type="button" className={styles.button} onClick={props.onClose} disabled={props.busy}>
                        Cancel
                    </button>
                    <button type="submit" className={styles.buttonPrimary} disabled={props.busy || !name}>
                        {props.busy ? "Sending…" : "Send request"}
                    </button>
                </div>
            </form>
        </Modal>
    );
}
