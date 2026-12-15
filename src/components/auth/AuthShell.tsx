import Link from "next/link";
import { CobraiLogo } from "@/components/brand/CobraiLogo";
import styles from "@/styles/auth.module.css";

type AuthShellProps = {
    mode: "login" | "signup";
    title: string;
    subtitle: string;
    children: React.ReactNode;
};

/** Log in and sign up: one centred column on white, no side image. */
export default function AuthShell({ mode, title, subtitle, children }: AuthShellProps) {
    return (
        <div className={styles.page}>
            <main className={styles.main}>
                <div className={styles.inner}>
                    <Link href="/" className={styles.brand} aria-label="Cobrai home">
                        <CobraiLogo height={24} />
                    </Link>

                    <nav className={styles.toggle} aria-label="Log in or sign up">
                        <Link
                            href="/login"
                            className={`${styles.toggleItem} ${mode === "login" ? styles.toggleActive : ""}`}
                            aria-current={mode === "login" ? "page" : undefined}
                        >
                            {LOGIN_ICON}
                            Log in
                        </Link>
                        <Link
                            href="/signup"
                            className={`${styles.toggleItem} ${mode === "signup" ? styles.toggleActive : ""}`}
                            aria-current={mode === "signup" ? "page" : undefined}
                        >
                            {SIGNUP_ICON}
                            Sign up
                        </Link>
                    </nav>

                    <h1 className={styles.title}>{title}</h1>
                    <p className={styles.subtitle}>{subtitle}</p>

                    {children}
                </div>
            </main>

            <footer className={styles.pageFooter}>
                <span>© {new Date().getFullYear()} Cobrai</span>
                <Link href="/privacy">Privacy</Link>
                <Link href="/terms">Terms</Link>
            </footer>
        </div>
    );
}

const iconProps = {
    width: 14,
    height: 14,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
};

const LOGIN_ICON = (
    <svg {...iconProps}>
        <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
        <path d="M10 17l5-5-5-5" />
        <path d="M15 12H3" />
    </svg>
);

const SIGNUP_ICON = (
    <svg {...iconProps}>
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M19 8v6" />
        <path d="M22 11h-6" />
    </svg>
);
