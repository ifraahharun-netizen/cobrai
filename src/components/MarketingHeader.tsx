import Link from "next/link";
import { CobraiLogo } from "@/components/brand/CobraiLogo";
import styles from "./MarketingHeader.module.css";

/** Marketing pages: just the logo and a Log in button. */
export default function MarketingHeader() {
    return (
        <header className={styles.header}>
            <div className={styles.inner}>
                <Link href="/" aria-label="Cobrai home" className={styles.logo}>
                    <CobraiLogo height={24} />
                </Link>

                <Link href="/login" className={styles.login}>
                    Log in
                </Link>
            </div>
        </header>
    );
}
