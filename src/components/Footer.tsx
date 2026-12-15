"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CobraiLogo } from "@/components/brand/CobraiLogo";
import styles from "./Footer.module.css";

export default function Footer() {
    const pathname = usePathname();
    // The home page has its own closing call to action.
    const showTopCta = pathname !== "/";

    return (
        <footer className={styles.footer}>
            <div className={styles.inner}>
                {showTopCta && (
                    <section className={styles.cta}>
                        <h2>Start with your own data</h2>
                        <p>Your first risk list and MRR forecast in minutes.</p>
                        <div className={styles.ctaActions}>
                            <Link href="/signup" className={styles.primaryBtn}>
                                Start free trial
                            </Link>
                            {pathname !== "/pricing" && (
                                <Link href="/pricing" className={styles.secondaryBtn}>
                                    View pricing
                                </Link>
                            )}
                        </div>
                    </section>
                )}

                <div className={styles.grid}>
                    <div className={styles.brandCol}>
                        <Link href="/" className={styles.brand} aria-label="Cobrai home">
                            <CobraiLogo height={22} />
                        </Link>
                        <p>Retention intelligence for subscription businesses.</p>
                    </div>

                    <nav className={styles.col} aria-label="Product">
                        <span className={styles.heading}>Product</span>
                        <Link href="/pricing">Pricing</Link>
                        <Link href="/signup">Start free trial</Link>
                    </nav>

                    <nav className={styles.col} aria-label="Account">
                        <span className={styles.heading}>Account</span>
                        <Link href="/login">Log in</Link>
                        <Link href="/signup">Sign up</Link>
                    </nav>

                    <nav className={styles.col} aria-label="Legal">
                        <span className={styles.heading}>Legal</span>
                        <Link href="/privacy">Privacy Policy</Link>
                        <Link href="/terms">Terms &amp; Conditions</Link>
                    </nav>
                </div>

                <div className={styles.bottom}>
                    © {new Date().getFullYear()} Cobrai Ltd. All rights reserved.
                </div>
            </div>
        </footer>
    );
}
