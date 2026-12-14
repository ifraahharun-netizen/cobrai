import { redirect } from "next/navigation";
import { isAdmin } from "@/lib/admin/auth";
import styles from "./login.module.css";

type Props = { searchParams: Promise<{ error?: string }> };

export default async function AdminLoginPage({ searchParams }: Props) {
    if (await isAdmin()) redirect("/admin/conversion");

    const { error } = await searchParams;

    return (
        <main className={styles.page}>
            <form className={styles.card} action="/api/admin/login" method="POST">
                <span className={styles.eyebrow}>Cobrai admin</span>
                <h1>Sign in</h1>
                <label>
                    Admin password
                    <input type="password" name="secret" autoComplete="current-password" required autoFocus />
                </label>
                {error ? <p className={styles.error}>The password is incorrect.</p> : null}
                <button type="submit">Sign in</button>
            </form>
        </main>
    );
}
