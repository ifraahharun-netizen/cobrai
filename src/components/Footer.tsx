import Link from "next/link";
import { CobraiLogo } from "@/components/brand/CobraiLogo";
import styles from "./Footer.module.css";

export default function Footer() {
    return (
        <footer className={styles.footer}>
            <section className={styles.cta}>
                <div className={styles.glow} aria-hidden="true" />
                <h2>
                    Find churn early and
                    <br />
                    protect your recurring revenue
                </h2>
                <Link href="/signup" className={styles.ctaBtn}>
                    Start free trial
                </Link>
            </section>

            <div className={styles.inner}>
                <div className={styles.brandCol}>
                    <Link href="/" className={styles.brand} aria-label="Cobrai home">
                        <CobraiLogo height={18} />
                    </Link>
                    <p>Retention intelligence for subscription businesses.</p>
                    <p className={styles.copy}>© {new Date().getFullYear()} Cobrai Ltd. All rights reserved.</p>
                </div>

                <div className={styles.cols}>
                    <nav className={styles.col} aria-label="Account">
                        <span className={styles.heading}>Account</span>
                        <Link href="/signup">Start free trial</Link>
                        <Link href="/login">Log in</Link>
                    </nav>

                    <nav className={styles.col} aria-label="Legal">
                        <span className={styles.heading}>Legal</span>
                        <Link href="/privacy">Privacy</Link>
                        <Link href="/terms">Terms</Link>
                    </nav>
                </div>
            </div>
        </footer>
    );
}
