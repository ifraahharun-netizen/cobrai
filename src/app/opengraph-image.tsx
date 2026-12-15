import { ImageResponse } from "next/og";

// The picture shown when a cobrai.uk link is shared (LinkedIn, Slack, WhatsApp…).
export const alt = "Cobrai: stop churn before revenue drops";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const MARK = (
    <svg width="64" height="64" viewBox="0 0 64 64">
        <path d="M 8 32 A 24 24 0 0 1 32 8 L 32 19 A 13 13 0 0 0 19 32 Z" fill="#09090B" />
        <path d="M 56 32 A 24 24 0 0 1 32 56 L 32 45 A 13 13 0 0 0 45 32 Z" fill="#09090B" />
        <path d="M 32 24 L 40 32 L 32 40 L 24 32 Z" fill="#09090B" />
    </svg>
);

const ROWS = [
    { name: "CedarWorks", why: "Card failing", score: 91, mrr: "£21.9k", bar: 91 },
    { name: "Kite Labs", why: "Usage down 58%", score: 87, mrr: "£12.9k", bar: 87 },
    { name: "NovaPay", why: "Renewal stalled", score: 76, mrr: "£8.4k", bar: 76 },
];

export default function OpengraphImage() {
    return new ImageResponse(
        (
            <div
                style={{
                    width: "100%",
                    height: "100%",
                    display: "flex",
                    padding: "72px 80px",
                    background:
                        "radial-gradient(circle at 85% 20%, rgba(251,186,130,0.35), transparent 45%), radial-gradient(circle at 70% 95%, rgba(196,181,253,0.35), transparent 45%), #faf8f6",
                    fontFamily: "sans-serif",
                    color: "#111111",
                }}
            >
                <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width: 560 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
                        {MARK}
                        <span style={{ fontSize: 44, fontWeight: 700, letterSpacing: -1 }}>cobrai</span>
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
                        <div style={{ fontSize: 68, fontWeight: 700, lineHeight: 1.05, letterSpacing: -2 }}>
                            Stop churn before revenue drops
                        </div>
                        <div style={{ fontSize: 28, color: "#52525b", lineHeight: 1.35 }}>
                            Find at-risk customers, ask Claude why, and act before they leave.
                        </div>
                    </div>

                    <div style={{ fontSize: 24, color: "#71717a" }}>cobrai.uk · 14-day free trial</div>
                </div>

                <div
                    style={{
                        marginLeft: "auto",
                        alignSelf: "center",
                        width: 460,
                        display: "flex",
                        flexDirection: "column",
                        background: "#ffffff",
                        borderRadius: 24,
                        border: "1px solid rgba(15,23,42,0.08)",
                        boxShadow: "0 24px 60px rgba(15,23,42,0.10)",
                        padding: 28,
                    }}
                >
                    <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 18 }}>
                        <span style={{ fontSize: 22, fontWeight: 600 }}>Accounts at risk</span>
                        <span style={{ fontSize: 22, fontWeight: 600, color: "#b42318" }}>£43.2k MRR</span>
                    </div>
                    {ROWS.map((row) => (
                        <div
                            key={row.name}
                            style={{
                                display: "flex",
                                alignItems: "center",
                                padding: "16px 0",
                                borderTop: "1px solid rgba(15,23,42,0.07)",
                            }}
                        >
                            <div style={{ display: "flex", flexDirection: "column", width: 210 }}>
                                <span style={{ fontSize: 21, fontWeight: 600 }}>{row.name}</span>
                                <span style={{ fontSize: 17, color: "#71717a" }}>{row.why}</span>
                            </div>
                            <div style={{ display: "flex", width: 90, height: 8, borderRadius: 8, background: "#f1efec" }}>
                                <div
                                    style={{
                                        width: `${row.bar}%`,
                                        height: 8,
                                        borderRadius: 8,
                                        background: "linear-gradient(90deg, #fbba82, #f4a8be)",
                                    }}
                                />
                            </div>
                            <span style={{ fontSize: 21, fontWeight: 700, marginLeft: 18, width: 36 }}>{row.score}</span>
                            <span style={{ fontSize: 19, color: "#52525b", marginLeft: "auto" }}>{row.mrr}</span>
                        </div>
                    ))}
                </div>
            </div>
        ),
        size
    );
}
