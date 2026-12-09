import styles from "./actionImpact.module.css";

type Outcome = "success" | "pending" | "failed";
type OutcomeCounts = Record<Outcome, number>;

const OUTCOMES: { key: Outcome; label: string }[] = [
    { key: "success", label: "Succeeded" },
    { key: "pending", label: "Pending" },
    { key: "failed", label: "Failed" },
];

function monthName(key: string, style: "short" | "long") {
    const [year, month] = key.split("-").map(Number);
    const date = new Date(year, month - 1, 1);

    // en-GB shortens September to "Sept"; three letters keeps the axis even.
    if (style === "short") return date.toLocaleDateString("en-GB", { month: "short" }).slice(0, 3);
    return date.toLocaleDateString("en-GB", { month: "long", year: "numeric" });
}

/** Rounds up to a whole-pound step (1, 2 or 5 × 10ⁿ) that gives at most three gridlines. */
function axisStep(maxMinor: number) {
    const rough = Math.max(maxMinor, 300) / 3;
    const base = 10 ** Math.floor(Math.log10(rough));
    return ([1, 2, 5, 10].find((m) => m * base >= rough) ?? 10) * base;
}

export function RevenueProtectedCard({
    months,
    formatMoney,
}: {
    months: { month: string; valueMinor: number }[];
    formatMoney: (minor: number) => string;
}) {
    const current = months[months.length - 1];
    const previous = months[months.length - 2];
    const total = months.reduce((sum, item) => sum + item.valueMinor, 0);

    const step = axisStep(Math.max(0, ...months.map((item) => item.valueMinor)));
    const top = step * 3;
    const change = current && previous ? current.valueMinor - previous.valueMinor : 0;
    const best = months.reduce<(typeof months)[number] | null>(
        (winner, item) => (!winner || item.valueMinor >= winner.valueMinor ? item : winner),
        null
    );

    return (
        <section className={styles.card} aria-labelledby="saved-title">
            <h2 id="saved-title" className={styles.cardTitle}>Revenue protected over time</h2>

            {current && total > 0 ? (
                <>
                    <div className={styles.heroRow}>
                        <span className={styles.heroValue}>{formatMoney(current.valueMinor)}</span>
                        <span className={styles.heroNote}>
                            this month
                            {previous && change !== 0 ? (
                                <>
                                    {", "}
                                    <span className={change > 0 ? styles.deltaUp : styles.deltaDown}>
                                        {formatMoney(Math.abs(change))} {change > 0 ? "more" : "less"}
                                    </span>
                                    {` than ${monthName(previous.month, "long").split(" ")[0]}`}
                                </>
                            ) : null}
                        </span>
                    </div>

                    <div className={styles.plot}>
                        {[0, 1, 2, 3].map((line) => (
                            <div
                                key={line}
                                className={styles.gridLine}
                                style={{ bottom: `${(line / 3) * 100}%` }}
                                aria-hidden="true"
                            >
                                <span>{formatMoney(step * line)}</span>
                            </div>
                        ))}

                        <div className={styles.columns} role="list" aria-label="Revenue protected by month">
                            {months.map((item) => {
                                const height = `${(item.valueMinor / top) * 100}%`;

                                return (
                                    <div
                                        key={item.month}
                                        role="listitem"
                                        tabIndex={0}
                                        aria-label={`${monthName(item.month, "long")}: ${formatMoney(item.valueMinor)}`}
                                        className={`${styles.column} ${item === current ? styles.columnNow : ""}`}
                                    >
                                        <div className={styles.columnBar} style={{ height }} />
                                        <div className={styles.columnTip} style={{ bottom: height }}>
                                            <strong>{formatMoney(item.valueMinor)}</strong>
                                            {monthName(item.month, "long")}
                                        </div>
                                        <span className={styles.columnLabel}>{monthName(item.month, "short")}</span>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    <dl className={styles.facts}>
                        <div>
                            <dt>Last {months.length} months</dt>
                            <dd>{formatMoney(total)}</dd>
                        </div>
                        <div>
                            <dt>Monthly average</dt>
                            <dd>{formatMoney(total / months.length)}</dd>
                        </div>
                        <div>
                            <dt>Best month</dt>
                            <dd>{best ? monthName(best.month, "long") : "—"}</dd>
                        </div>
                    </dl>
                </>
            ) : (
                <p className={styles.cardEmpty}>Your monthly totals appear here once an action protects revenue.</p>
            )}
        </section>
    );
}

export function OutcomesCard({
    total,
    counts,
    byKind,
    formatMoney,
}: {
    total: number;
    counts: OutcomeCounts;
    byKind: { kind: string; label: string; total: number; counts: OutcomeCounts; savedMinor: number }[];
    formatMoney: (minor: number) => string;
}) {
    const shown = OUTCOMES.filter(({ key }) => counts[key] > 0);

    return (
        <section className={styles.card} aria-labelledby="outcomes-title">
            <h2 id="outcomes-title" className={styles.cardTitle}>Outcomes</h2>

            {total > 0 ? (
                <>
                    <div className={styles.heroRow}>
                        <span className={styles.heroValue}>{Math.round((counts.success / total) * 100)}%</span>
                        <span className={styles.heroNote}>
                            {counts.success} of {total} action{total === 1 ? "" : "s"} succeeded
                        </span>
                    </div>

                    <div className={styles.splitBar} aria-hidden="true">
                        {shown.map(({ key, label }) => (
                            <div
                                key={key}
                                className={styles[`fill_${key}`]}
                                style={{ flex: counts[key] }}
                                title={`${label}: ${counts[key]} of ${total}`}
                            />
                        ))}
                    </div>

                    <ul className={styles.legend}>
                        {OUTCOMES.map(({ key, label }) => (
                            <li key={key}>
                                <span className={`${styles.swatch} ${styles[`fill_${key}`]}`} aria-hidden="true" />
                                {label} <strong>{counts[key]}</strong>
                            </li>
                        ))}
                    </ul>

                    <ul className={styles.kinds}>
                        {byKind.map((item) => {
                            const parts = OUTCOMES.filter(({ key }) => item.counts[key] > 0).map(
                                ({ key, label }) => `${item.counts[key]} ${label.toLowerCase()}`
                            );

                            return (
                                <li key={item.kind}>
                                    <span className={styles.kindMain}>
                                        <strong>{item.label}</strong>
                                        {parts.length ? parts.join(", ") : "None yet"}
                                    </span>
                                    <span className={styles.kindSaved}>
                                        <strong>{formatMoney(item.savedMinor)}</strong>
                                        protected
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                </>
            ) : (
                <p className={styles.cardEmpty}>Results appear here once you run an action.</p>
            )}
        </section>
    );
}
