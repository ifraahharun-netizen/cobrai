"use client";

import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import styles from "./integrations.module.css";

/** A native modal dialog, so focus stays inside and Escape closes it. */
export function Modal({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
    const ref = useRef<HTMLDialogElement>(null);

    useEffect(() => {
        const dialog = ref.current;
        if (dialog && !dialog.open) dialog.showModal();
        return () => dialog?.close();
    }, []);

    return (
        <dialog
            ref={ref}
            className={styles.dialog}
            aria-label={label}
            onCancel={(e) => {
                e.preventDefault();
                onClose();
            }}
            onMouseDown={(e) => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <div className={styles.dialogInner}>
                <button type="button" className={styles.closeButton} aria-label="Close" onClick={onClose}>
                    <X size={16} aria-hidden="true" />
                </button>
                {children}
            </div>
        </dialog>
    );
}
