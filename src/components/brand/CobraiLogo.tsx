// The Cobrai logo: the mark (two quarter-arcs around a diamond) and the
// "cobrai" wordmark in Plus Jakarta Sans. It draws in currentColor, so it
// follows the text colour and turns light in dark mode.

import { Plus_Jakarta_Sans } from "next/font/google";

const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], weight: ["700"], display: "swap" });

export function CobraiMark({ size = 24, className }: { size?: number; className?: string }) {
    return (
        <svg
            width={size}
            height={size}
            viewBox="8 8 48 48"
            fill="none"
            aria-hidden="true"
            className={className}
        >
            <path d="M 8 32 A 24 24 0 0 1 32 8 L 32 19 A 13 13 0 0 0 19 32 Z" fill="currentColor" />
            <path d="M 56 32 A 24 24 0 0 1 32 56 L 32 45 A 13 13 0 0 0 45 32 Z" fill="currentColor" />
            <path d="M 32 24 L 40 32 L 32 40 L 24 32 Z" fill="currentColor" />
        </svg>
    );
}

/** Mark and wordmark. `height` is the mark's size; the word scales with it. */
export function CobraiLogo({ height = 28, className }: { height?: number; className?: string }) {
    return (
        <span
            className={className}
            style={{ display: "inline-flex", alignItems: "center", gap: height * 0.38, lineHeight: 1 }}
        >
            <CobraiMark size={height} />
            <span
                className={jakarta.className}
                style={{
                    fontSize: height * 0.98,
                    fontWeight: 700,
                    letterSpacing: "-0.025em",
                    transform: `translateY(-${height * 0.04}px)`,
                }}
            >
                cobrai
            </span>
            <span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>
                Cobrai
            </span>
        </span>
    );
}
