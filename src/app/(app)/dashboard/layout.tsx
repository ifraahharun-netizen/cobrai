"use client";

import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { Plus_Jakarta_Sans } from "next/font/google";
import { onAuthStateChanged, type User } from "firebase/auth";

import { getFirebaseAuth } from "@/lib/firebase.client";
import { useApplyTheme } from "@/lib/theme";
import Sidebar from "./_components/Sidebar";
import TrialUpgradeGate, {
    type TrialStatus,
} from "./_components/TrialUpgradeGate";
import TrialEndingBanner, { shouldShowTrialBanner } from "./_components/TrialEndingBanner";
import styles from "./dashboardLayout.module.css";

// Loaded on demand: it's the only part of every dashboard page that uses
// Firestore, so the database library stays out of the main bundle.
const FirstRunModal = dynamic(() => import("./onboarding/FirstRunModal"), { ssr: false });

const jakarta = Plus_Jakarta_Sans({
    subsets: ["latin"],
    weight: ["400", "500", "600", "700"],
    display: "swap",
});

// The expired-trial "AI Retention Report" paywall is switched off for now.
// Set this back to true to lock the dashboard again when a trial ends.
// Lock the dashboard once the free trial ends without a paid plan (the API enforces it too).
const TRIAL_GATE_ENABLED = true;

type TrialStatusSuccessResponse =TrialStatus & {
    ok: true;
};

type TrialStatusErrorResponse = {
    ok: false;
    error?: string;
};

type TrialStatusResponse =
    | TrialStatusSuccessResponse
    | TrialStatusErrorResponse;

const SIDEBAR_COLLAPSED_KEY = "cobrai:sidebar-collapsed";

export default function DashboardLayout({
    children,
}: {
    children: ReactNode;
}) {
    const router = useRouter();
    useApplyTheme();
    const logoutTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const [authChecked, setAuthChecked] = useState(false);
    const [user, setUser] = useState<User | null>(null);
    const [trialStatus, setTrialStatus] = useState<TrialStatus | null>(null);
    const [reportOpen, setReportOpen] = useState(false);
    const [trialChecked, setTrialChecked] = useState(false);
    const [trialError, setTrialError] = useState("");
    // Folded sidebar is remembered in this browser.
    const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
        if (typeof window === "undefined") return false;
        try {
            return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
        } catch {
            return false;
        }
    });

    // On phones and narrow windows the full sidebar would squeeze the page,
    // so it shows as the icon rail there whatever the saved choice is.
    const [isNarrow, setIsNarrow] = useState(false);
    useEffect(() => {
        const query = window.matchMedia("(max-width: 760px)");
        const update = () => setIsNarrow(query.matches);
        update();
        query.addEventListener("change", update);
        return () => query.removeEventListener("change", update);
    }, []);
    const railOnly = sidebarCollapsed || isNarrow;

    const toggleSidebar = () => {
        setSidebarCollapsed((collapsed) => {
            const next = !collapsed;
            try {
                window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
            } catch {
                // Not critical.
            }
            return next;
        });
    };

    useEffect(() => {
        const auth = getFirebaseAuth();

        const unsub = onAuthStateChanged(auth, (currentUser) => {
            setAuthChecked(true);

            if (logoutTimer.current) {
                clearTimeout(logoutTimer.current);
                logoutTimer.current = null;
            }

            if (!currentUser) {
                setTrialStatus(null);
                setTrialChecked(false);

                logoutTimer.current = setTimeout(() => {
                    if (!auth.currentUser) {
                        setUser(null);
                        router.replace("/login");
                    }
                }, 1200);

                return;
            }

            setUser(currentUser);
        });

        return () => {
            if (logoutTimer.current) {
                clearTimeout(logoutTimer.current);
                logoutTimer.current = null;
            }

            unsub();
        };
    }, [router]);

    useEffect(() => {
        if (!user) return;

        const authenticatedUser = user;
        let cancelled = false;

        async function initialiseWorkspaceAndTrial() {
            setTrialChecked(false);
            setTrialError("");

            try {
                const token = await authenticatedUser.getIdToken();

                const fetchTrial = () =>
                    fetch("/api/billing/trial-status", {
                        method: "GET",
                        headers: {
                            Authorization: `Bearer ${token}`,
                        },
                        cache: "no-store",
                    });

                // Returning users already have a workspace, so check the trial at
                // the same time as onboarding instead of after it (one round trip
                // less before any page loads). A brand-new user's first check
                // fails, and is asked again once onboarding has made the workspace.
                const earlyTrial = fetchTrial().catch(() => null);

                const onboardResponse = await fetch("/api/onboard", {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${token}`,
                    },
                    cache: "no-store",
                });

                if (!onboardResponse.ok) {
                    const onboardData = (await onboardResponse
                        .json()
                        .catch(() => null)) as
                        | {
                            error?: string;
                        }
                        | null;

                    throw new Error(
                        onboardData?.error ||
                        "Unable to initialise your workspace."
                    );
                }

                const early = await earlyTrial;
                const trialResponse = early?.ok ? early : await fetchTrial();

                const trialData = (await trialResponse
                    .json()
                    .catch(() => null)) as TrialStatusResponse | null;

                if (!trialResponse.ok || !trialData) {
                    throw new Error(
                        "Unable to verify your trial status."
                    );
                }

                if (!trialData.ok) {
                    throw new Error(
                        trialData.error ||
                        "Unable to verify your trial status."
                    );
                }

                if (!cancelled) {
                    const { ok: _ok, ...status } = trialData;
                    setTrialStatus(status);
                }
            } catch (error) {
                console.error(
                    "Dashboard initialisation failed:",
                    error
                );

                if (!cancelled) {
                    setTrialError(
                        error instanceof Error
                            ? error.message
                            : "Unable to load your workspace."
                    );
                }
            } finally {
                if (!cancelled) {
                    setTrialChecked(true);
                }
            }
        }

        void initialiseWorkspaceAndTrial();

        return () => {
            cancelled = true;
        };
    }, [user]);

    if (!authChecked) {
        return (
            <div
                className={`${styles.loadingScreen} ${jakarta.className}`}
            >
                Loading Cobrai...
            </div>
        );
    }

    if (!user) {
        return (
            <div
                className={`${styles.loadingScreen} ${jakarta.className}`}
            >
                Restoring session...
            </div>
        );
    }

    if (!trialChecked) {
        return (
            <div
                className={`${styles.loadingScreen} ${jakarta.className}`}
            >
                Preparing your workspace...
            </div>
        );
    }

    if (trialError || !trialStatus) {
        return (
            <div
                className={`${styles.loadingScreen} ${jakarta.className}`}
            >
                <div>
                    <p>
                        {trialError ||
                            "Unable to load your workspace."}
                    </p>

                    <button
                        type="button"
                        onClick={() => window.location.reload()}
                    >
                        Try again
                    </button>
                </div>
            </div>
        );
    }

    const dashboardLocked =
        TRIAL_GATE_ENABLED &&
        trialStatus.trialExpired &&
        !trialStatus.hasActiveSubscription;

    return (
        <div className={`${styles.shell} ${jakarta.className}`}>
            <div
                aria-hidden={dashboardLocked}
                inert={dashboardLocked ? true : undefined}
                style={{
                    display: "contents",
                    pointerEvents: dashboardLocked
                        ? "none"
                        : undefined,
                    userSelect: dashboardLocked
                        ? "none"
                        : undefined,
                }}
            >
                <aside
                    className={`${styles.sidebarWrap} ${railOnly ? styles.sidebarWrapCollapsed : ""}`}
                >
                    <Sidebar collapsed={railOnly} onToggle={isNarrow ? undefined : toggleSidebar} />
                </aside>

                <main className={styles.main}>
                    {TRIAL_GATE_ENABLED && shouldShowTrialBanner(trialStatus) ? (
                        <TrialEndingBanner user={user} status={trialStatus} onOpenReport={() => setReportOpen(true)} />
                    ) : null}
                    {children}
                </main>

                {!dashboardLocked ? <FirstRunModal /> : null}
            </div>

            {TRIAL_GATE_ENABLED ? (
                <TrialUpgradeGate
                    user={user}
                    status={trialStatus}
                />
            ) : null}

            {/* Same report, opened early from the "trial ends soon" banner. */}
            {TRIAL_GATE_ENABLED && reportOpen && !dashboardLocked ? (
                <TrialUpgradeGate
                    user={user}
                    status={trialStatus}
                    mode="reminder"
                    onClose={() => setReportOpen(false)}
                />
            ) : null}
        </div>
    );
}