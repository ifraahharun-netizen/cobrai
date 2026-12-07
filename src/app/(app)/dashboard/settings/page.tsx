"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Check } from "lucide-react";
import styles from "./settings.module.css";
import { onAuthStateChanged, updateProfile, type User } from "firebase/auth";
import { getFirebaseAuth } from "@/lib/firebase.client";
import { getFirebaseDb } from "@/lib/firebase.data.client";
import { doc, getDoc, serverTimestamp, setDoc } from "firebase/firestore";


const auth = getFirebaseAuth();
const db = getFirebaseDb();

const STARTER_FEATURES = [
    "AI-powered churn insights",
    "Complete customer list ranked by risk score and MRR",
    "Customer health scoring",
    "Limited AI-generated retention emails",
    "MRR and churn trend charts",
    "Limited visibility into MRR and churn drivers",
];

const PRO_FEATURES = [
    "Everything in Starter",
    "Claude summaries and questions (500 a month)",
    "Advanced MRR forecasting",
    "Churn prediction and retention signals",
    "Unlimited AI retention emails",
    "Card update links for failed payments",
    "Retention execution monitoring",
    "Full visibility into MRR and churn drivers",
];

const TERM_IDS = {
    privacy: "a777b328-38d8-4bef-8046-88844055517f",
    terms: "232e972c-8924-4d89-9111-0aa5cc2ce0a5",
    cookie: "3e188e15-88f8-4ab9-aa2b-ef56422dd785",
};

type ProfileForm = {
    name: string;
    email: string;
    role: string;
    location: string;
    photoURL: string;
};

type BillingPlan = "free" | "starter" | "pro";
type LegalModalType = "terms" | "privacy" | "cookie" | null;

const LEGAL_LINKS: { type: Exclude<LegalModalType, null>; label: string }[] = [
    { type: "terms", label: "Terms and conditions" },
    { type: "privacy", label: "Privacy policy" },
    { type: "cookie", label: "Cookie policy" },
];

type BillingSummary = {
    workspaceId: string | null;
    plan: BillingPlan;
    billingStatus: string | null;
    renewalDate: string | null;
    trialEndsAt: string | null;
    stripeCustomerId: string | null;
    stripeSubscriptionId: string | null;
    hasBilling: boolean;
};




const emptyBillingSummary: BillingSummary = {
    workspaceId: null,
    plan: "free",
    billingStatus: null,
    renewalDate: null,
    trialEndsAt: null,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    hasBilling: false,
};


function formatPlanName(plan: BillingPlan | null | undefined) {
    if (!plan || plan === "free") return "Free Trial";
    if (plan === "pro") return "Pro";
    return "Starter";
}

function formatBillingStatus(status: string | null | undefined) {
    if (!status) return "Not available yet";

    switch (status) {
        case "active":
            return "Active";
        case "trialing":
            return "Trialing";
        case "past_due":
            return "Past due";
        case "canceled":
            return "Canceled";
        case "incomplete":
            return "Incomplete";
        case "incomplete_expired":
            return "Incomplete expired";
        case "unpaid":
            return "Unpaid";
        default:
            return status;
    }
}

function formatDate(value: string | null | undefined) {
    if (!value) return "Not available yet";

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Not available yet";

    return new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
    }).format(date);
}

function getTrialDaysLeft(value: string | null | undefined) {
    if (!value) return 0;
    const end = new Date(value).getTime();
    if (Number.isNaN(end)) return 0;
    const diff = end - Date.now();
    if (diff <= 0) return 0;
    return Math.ceil(diff / (1000 * 60 * 60 * 24));
}

function isTrialActive(value: string | null | undefined) {
    return getTrialDaysLeft(value) > 0;
}

function SettingsPageContent() {
    const searchParams = useSearchParams();
    const router = useRouter();

    // Section to scroll to, from links such as ?tab=manage-plan.
    const [focusSection, setFocusSection] = useState<string | null>(null);
    const [legalModal, setLegalModal] = useState<LegalModalType>(null);
    const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
    const [supportEmail, setSupportEmail] = useState("");
    const [supportRequest, setSupportRequest] = useState("");
    const [sendingSupport, setSendingSupport] = useState(false);
    const [supportMessage, setSupportMessage] = useState<string | null>(null);

    const [form, setForm] = useState<ProfileForm>({
        name: "",
        email: "",
        role: "",
        location: "",
        photoURL: "",
    });

    const [billing, setBilling] = useState<BillingSummary>(emptyBillingSummary);
    const [isDemoMode, setIsDemoMode] = useState(false);

    const [isEditingProfile, setIsEditingProfile] = useState(false);
    const [loadingUser, setLoadingUser] = useState(true);
    const [savingProfile, setSavingProfile] = useState(false);
    const [loadingBilling, setLoadingBilling] = useState(false);
    const [startingCheckout, setStartingCheckout] = useState(false);
    const [openingPortal, setOpeningPortal] = useState(false);

    // Shown on the profile; comes from the workspace.
    const [workspaceName, setWorkspaceName] = useState("");

    const [profileMessage, setProfileMessage] = useState<string | null>(null);
    const [billingMessage, setBillingMessage] = useState<string | null>(null);

    useEffect(() => {
        if (!legalModal) return;

        const existingScript = document.getElementById("termly-jssdk");

        if (existingScript) {
            existingScript.remove();
        }

        const script = document.createElement("script");
        script.id = "termly-jssdk";
        script.type = "text/javascript";
        script.src = "https://app.termly.io/embed-policy.min.js";
        script.async = true;

        document.body.appendChild(script);
    }, [legalModal]);

    async function loadBilling() {
        try {
            if (!auth.currentUser) {
                setBilling(emptyBillingSummary);
                return;
            }

            setLoadingBilling(true);

            const token = await auth.currentUser.getIdToken();

            const res = await fetch("/api/stripe/billing-summary", {
                method: "GET",
                cache: "no-store",
                headers: {
                    Authorization: `Bearer ${token}`,
                },
            });

            if (!res.ok) {
                throw new Error("Failed to load billing summary");
            }

            const data = await res.json();

            setBilling({
                workspaceId: data.workspaceId ?? null,
                plan:
                    data.plan === "pro"
                        ? "pro"
                        : data.plan === "starter"
                            ? "starter"
                            : "free",
                billingStatus: data.billingStatus ?? null,
                renewalDate: data.renewalDate ?? null,
                trialEndsAt: data.trialEndsAt ?? null,
                stripeCustomerId: data.stripeCustomerId ?? null,
                stripeSubscriptionId: data.stripeSubscriptionId ?? null,
                hasBilling: !!data.hasBilling,
            });
        } catch (error) {
            console.error("[Settings] loadBilling failed:", error);
            setBilling(emptyBillingSummary);
        } finally {
            setLoadingBilling(false);
        }
    }

    async function loadWorkspaceName(user?: User | null) {
        const currentUser = user || auth.currentUser;
        if (!currentUser) {
            setWorkspaceName("");
            return;
        }
        try {
            const token = await currentUser.getIdToken();
            const res = await fetch("/api/email/domain/settings", {
                cache: "no-store",
                headers: { Authorization: `Bearer ${token}` },
            });
            const data = await res.json().catch(() => null);
            setWorkspaceName(res.ok ? data?.settings?.workspaceName || "" : "");
        } catch (error) {
            console.error("[Settings] workspace name failed:", error);
        }
    }

    useEffect(() => {
        const unsubscribe = onAuthStateChanged(auth, async (user) => {
            setLoadingUser(true);
            setProfileMessage(null);
            setBillingMessage(null);

            if (!user) {
                setFirebaseUser(null);
                setIsDemoMode(false);
                setForm({
                    name: "",
                    email: "",
                    role: "",
                    location: "",
                    photoURL: "",
                });
                setBilling(emptyBillingSummary);
                setWorkspaceName("");
                setLoadingUser(false);
                return;
            }

            setFirebaseUser(user);

            try {
                const userRef = doc(db, "users", user.uid);
                const userSnap = await getDoc(userRef);
                const profile = userSnap.exists() ? userSnap.data() : null;

                const integrationSnap = await getDoc(
                    doc(db, "users", user.uid, "integrations", "main")
                );

                const integrationData = integrationSnap.exists()
                    ? integrationSnap.data()
                    : {};

                const stripeConnected =
                    integrationData?.stripe?.connected === true ||
                    integrationData?.stripeConnected === true ||
                    Boolean(integrationData?.stripeAccountId);

                const hubspotConnected =
                    integrationData?.hubspot?.connected === true ||
                    integrationData?.hubspotConnected === true ||
                    Boolean(integrationData?.hubspotAccessToken);

                const resendConnected =
                    integrationData?.resend?.connected === true ||
                    integrationData?.resend?.verified === true ||
                    integrationData?.resendConnected === true ||
                    integrationData?.resendVerified === true ||
                    integrationData?.sendingDomainStatus === "verified" ||
                    integrationData?.resend?.sendingDomainStatus === "verified" ||
                    Boolean(integrationData?.resendDomainId) ||
                    Boolean(integrationData?.resend?.resendDomainId);

                setIsDemoMode(!(stripeConnected && hubspotConnected && resendConnected));

                const mergedName = profile?.name || user.displayName || "";
                const mergedEmail = user.email || "";
                const mergedRole = profile?.role || "";
                const mergedLocation = profile?.location || "";
                const mergedPhotoURL = profile?.photoURL || user.photoURL || "";

                setSupportEmail(mergedEmail);

                setForm({
                    name: mergedName,
                    email: mergedEmail,
                    role: mergedRole,
                    location: mergedLocation,
                    photoURL: mergedPhotoURL,
                });

                await Promise.all([
                    loadBilling(),
                    loadWorkspaceName(user),
                ]);

                if (!userSnap.exists()) {
                    await setDoc(
                        userRef,
                        {
                            name: mergedName,
                            email: mergedEmail,
                            role: mergedRole,
                            location: mergedLocation,
                            photoURL: mergedPhotoURL,
                            createdAt: serverTimestamp(),
                            updatedAt: serverTimestamp(),
                        },
                        { merge: true }
                    );
                }
            } catch (error: any) {
                console.error("Failed to load settings:", error);
                setProfileMessage(error?.message || "Could not load user information.");
            } finally {
                setLoadingUser(false);
            }
        });

        return () => unsubscribe();
    }, []);

    useEffect(() => {
        const tab = searchParams.get("tab");
        const section = searchParams.get("section");
        const checkout = searchParams.get("checkout");
        const portal = searchParams.get("portal");

        if (tab === "manage-plan") {
            setFocusSection("plan");
        } else if (tab?.startsWith("Support")) {
            setFocusSection("support");
        }

        // Email sending is set up on the Integrations page now; older links still point here.
        if (tab === "Email" || tab === "Integration" || section === "resend") {
            router.replace("/dashboard/integrations#resend");
            return;
        }

        if (checkout === "success") {
            setFocusSection("plan");
            setBillingMessage("Checkout completed successfully.");
        } else if (checkout === "cancelled") {
            setFocusSection("plan");
            setBillingMessage("Checkout was cancelled.");
        } else if (portal === "returned") {
            setFocusSection("plan");
            setBillingMessage("Returned from billing portal.");
        }
    }, [searchParams, router]);

    useEffect(() => {
        if (!firebaseUser) return;

        const hasBillingQuery =
            searchParams.get("checkout") ||
            searchParams.get("portal") ||
            searchParams.get("tab") === "manage-plan";

        if (hasBillingQuery) {
            loadBilling();
        }
    }, [firebaseUser, searchParams]);

    useEffect(() => {
        if (!legalModal) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") setLegalModal(null);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [legalModal]);

    useEffect(() => {
        if (!focusSection || loadingUser) return;
        document.getElementById(focusSection)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, [focusSection, loadingUser]);

    function handleFieldChange(
        e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
    ) {
        const { name, value } = e.target;
        setForm((prev) => ({
            ...prev,
            [name]: value,
        }));
    }

    function handleStartEdit() {
        setProfileMessage(null);
        setIsEditingProfile(true);
    }

    async function handleCancelEdit() {
        if (!firebaseUser) return;

        try {
            const userRef = doc(db, "users", firebaseUser.uid);
            const userSnap = await getDoc(userRef);
            const profile = userSnap.exists() ? userSnap.data() : null;

            setForm({
                name: profile?.name || firebaseUser.displayName || "",
                email: firebaseUser.email || "",
                role: profile?.role || "",
                location: profile?.location || "",
                photoURL: profile?.photoURL || firebaseUser.photoURL || "",
            });

            setIsEditingProfile(false);
            setProfileMessage(null);
        } catch (error) {
            console.error(error);
            setProfileMessage("Could not reset profile changes.");
        }
    }

    async function handleSaveProfile() {
        if (!firebaseUser) return;

        try {
            setSavingProfile(true);
            setProfileMessage(null);

            const userRef = doc(db, "users", firebaseUser.uid);

            await setDoc(
                userRef,
                {
                    name: form.name,
                    email: firebaseUser.email || form.email,
                    role: form.role,
                    location: form.location,
                    photoURL: form.photoURL,
                    updatedAt: serverTimestamp(),
                },
                { merge: true }
            );

            if (form.name !== (firebaseUser.displayName || "")) {
                await updateProfile(firebaseUser, {
                    displayName: form.name,
                });
            }

            setIsEditingProfile(false);
            setProfileMessage("Profile updated successfully.");
        } catch (error) {
            console.error("Failed to save profile:", error);
            setProfileMessage("Failed to save profile changes.");
        } finally {
            setSavingProfile(false);
        }
    }

    async function handleUpgrade(plan: "starter" | "pro") {
        if (!firebaseUser) return;

        if (!billing.workspaceId) {
            setBillingMessage("No workspace found for billing.");
            return;
        }

        try {
            setStartingCheckout(true);
            setBillingMessage(null);

            const token = await firebaseUser.getIdToken();

            const res = await fetch("/api/stripe/checkout", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                    tier: plan,
                    workspaceId: billing.workspaceId,
                }),
            });

            const data = await res.json();

            if (!res.ok) {
                throw new Error(data?.error || "Failed to start checkout");
            }

            if (!data?.url) {
                throw new Error("Missing checkout URL");
            }

            window.location.href = data.url;
        } catch (error: any) {
            console.error("Failed to start checkout:", error);
            setBillingMessage(error?.message || "Unable to start checkout.");
        } finally {
            setStartingCheckout(false);
        }
    }

    async function handleManageBilling() {
        if (!firebaseUser) return;

        if (!billing.workspaceId) {
            setBillingMessage("No workspace found for billing.");
            return;
        }

        if (!billing.stripeCustomerId) {
            setBillingMessage("No Stripe billing account found yet. Choose a plan first to create billing.");
            return;
        }

        try {
            setOpeningPortal(true);
            setBillingMessage(null);

            const token = await firebaseUser.getIdToken();

            const res = await fetch("/api/stripe/portal", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                    workspaceId: billing.workspaceId,
                }),
            });

            const data = await res.json();

            if (!res.ok) {
                throw new Error(data?.error || "Failed to open billing portal");
            }

            if (!data?.url) {
                throw new Error("Missing billing portal URL");
            }

            window.location.href = data.url;
        } catch (error: any) {
            console.error("Failed to open billing portal:", error);
            setBillingMessage(error?.message || "Unable to open billing portal.");
        } finally {
            setOpeningPortal(false);
        }
    }

    async function handleSendSupportRequest() {
        if (!firebaseUser) return;

        try {
            setSendingSupport(true);
            setSupportMessage(null);

            if (!supportEmail.trim()) {
                throw new Error("Please enter your email address.");
            }

            if (!supportRequest.trim()) {
                throw new Error("Please describe your request.");
            }

            if (supportRequest.trim().length < 10) {
                throw new Error("Please write a little more detail.");
            }

            const token = await firebaseUser.getIdToken(true);

            const res = await fetch("/api/support/request", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                    email: supportEmail.trim().toLowerCase(),
                    request: supportRequest.trim(),
                    name: form.name || firebaseUser.displayName || "",
                }),
            });

            const data = await res.json();

            if (!res.ok) {
                throw new Error(data?.error || "Failed to send request.");
            }

            setSupportRequest("");
            setSupportMessage("Message sent. We’ll get back to you shortly.");
        } catch (error: any) {
            setSupportMessage(error?.message || "Could not send your request.");
        } finally {
            setSendingSupport(false);
        }
    }

    const currentPlanName = isDemoMode ? "Demo" : formatPlanName(billing.plan);
    const isFree = !isDemoMode && billing.plan === "free";
    const isStarter = !isDemoMode && billing.plan === "starter";
    const isPro = !isDemoMode && billing.plan === "pro";
    const trialActive = isTrialActive(billing.trialEndsAt);
    const trialDaysLeft = getTrialDaysLeft(billing.trialEndsAt);

    const planStatus = loadingBilling
        ? "Checking…"
        : isDemoMode
            ? "Demo access"
            : isFree && trialActive
                ? `Trial: ${trialDaysLeft} day${trialDaysLeft === 1 ? "" : "s"} left`
                : isFree
                    ? "Trial ended"
                    : billing.hasBilling && billing.billingStatus
                        ? formatBillingStatus(billing.billingStatus)
                        : "No active billing";
    const planStatusGood = isDemoMode || (isFree && trialActive) || billing.billingStatus === "active" || billing.billingStatus === "trialing";

    const dateLabel = isFree ? "Trial ends" : "Renews";
    const dateValue = loadingBilling
        ? "Loading…"
        : isFree && billing.trialEndsAt
            ? formatDate(billing.trialEndsAt)
            : !isFree && billing.renewalDate
                ? formatDate(billing.renewalDate)
                : "—";

    const show = (value: string, empty = "—") => (loadingUser ? "Loading…" : value || empty);
    const checkoutDisabled = startingCheckout || loadingBilling || !firebaseUser || !billing.workspaceId;

    const plans = [
        {
            id: "starter" as const,
            name: "Starter",
            price: "£99",
            tagline: "Spot churn risk early and prioritise the customers that matter most.",
            features: STARTER_FEATURES,
            current: isStarter,
            cta: "Choose Starter",
        },
        {
            id: "pro" as const,
            name: "Pro",
            price: "£299",
            tagline: "Forecast risk, recover failed payments and scale retention.",
            features: PRO_FEATURES,
            current: isPro,
            cta: "Upgrade to Pro",
        },
    ];

    return (
        <>
            <main className={styles.page}>
                <div className={styles.content}>
                    <header className={styles.heroCard}>
                        <p className={styles.eyebrow}>Your account</p>
                        <h1>Settings</h1>
                        <p className={styles.heroText}>
                            Your profile, your plan and billing, and how to reach us. Changes here apply to your
                            account; workspace tools live on Integrations.
                        </p>
                        <nav className={styles.jumpLinks} aria-label="Settings sections">
                            {[
                                ["profile", "Profile"],
                                ["plan", "Plan and billing"],
                                ["support", "Support"],
                                ["legal", "Legal"],
                            ].map(([id, label]) => (
                                <a key={id} href={`#${id}`}>
                                    {label}
                                </a>
                            ))}
                        </nav>
                    </header>

                    {/* Profile */}
                    <section id="profile" className={styles.section}>
                        <div className={styles.sectionHead}>
                            <div>
                                <h2 className={styles.sectionTitle}>Profile</h2>
                                <p className={styles.sectionText}>How you appear in Cobrai.</p>
                            </div>
                            {!isEditingProfile ? (
                                <button
                                    type="button"
                                    className={styles.button}
                                    onClick={handleStartEdit}
                                    disabled={loadingUser || !firebaseUser}
                                >
                                    Edit
                                </button>
                            ) : (
                                <div className={styles.buttonRow}>
                                    <button
                                        type="button"
                                        className={styles.button}
                                        onClick={handleCancelEdit}
                                        disabled={savingProfile}
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        type="button"
                                        className={styles.primaryButton}
                                        onClick={handleSaveProfile}
                                        disabled={savingProfile}
                                    >
                                        {savingProfile ? "Saving…" : "Save"}
                                    </button>
                                </div>
                            )}
                        </div>

                        {profileMessage && <p className={styles.notice}>{profileMessage}</p>}

                        <div className={`${styles.panel} ${styles.grid}`}>
                            <div className={styles.cell}>
                                <span className={styles.rowLabel}>Name</span>
                                {isEditingProfile ? (
                                    <input name="name" value={form.name} onChange={handleFieldChange} className={styles.input} />
                                ) : (
                                    <span className={styles.rowValue}>{show(form.name)}</span>
                                )}
                            </div>
                            <div className={styles.cell}>
                                <span className={styles.rowLabel}>Email</span>
                                <span className={styles.rowValue}>
                                    {show(form.email)}
                                    {isEditingProfile && <span className={styles.hint}>Your sign-in email can't be changed here.</span>}
                                </span>
                            </div>
                            <div className={styles.cell}>
                                <span className={styles.rowLabel}>Company</span>
                                <span className={styles.rowValue}>
                                    {show(workspaceName)}
                                    {isEditingProfile && <span className={styles.hint}>Comes from your workspace.</span>}
                                </span>
                            </div>
                            <div className={styles.cell}>
                                <span className={styles.rowLabel}>Role</span>
                                {isEditingProfile ? (
                                    <input name="role" value={form.role} onChange={handleFieldChange} className={styles.input} placeholder="e.g. Head of Customer Success" />
                                ) : (
                                    <span className={styles.rowValue}>{show(form.role)}</span>
                                )}
                            </div>
                            <div className={styles.cell}>
                                <span className={styles.rowLabel}>Location</span>
                                {isEditingProfile ? (
                                    <input name="location" value={form.location} onChange={handleFieldChange} className={styles.input} placeholder="e.g. London" />
                                ) : (
                                    <span className={styles.rowValue}>{show(form.location)}</span>
                                )}
                            </div>
                        </div>
                    </section>

                    {/* Plan and billing */}
                    <section id="plan" className={styles.section}>
                        <div className={styles.sectionHead}>
                            <div>
                                <h2 className={styles.sectionTitle}>Plan and billing</h2>
                                <p className={styles.sectionText}>
                                    {isDemoMode
                                        ? "Demo workspace with full access. Billing starts when you choose a plan."
                                        : "Your current plan and billing details."}
                                </p>
                            </div>
                            {!isDemoMode && billing.stripeCustomerId && (
                                <button
                                    type="button"
                                    className={styles.button}
                                    onClick={handleManageBilling}
                                    disabled={openingPortal || loadingBilling || !billing.workspaceId}
                                >
                                    {openingPortal ? "Opening…" : "Manage billing"}
                                </button>
                            )}
                        </div>

                        {billingMessage && <p className={styles.notice}>{billingMessage}</p>}

                        <div className={styles.panel}>
                            <div className={styles.row}>
                                <span className={styles.rowLabel}>Current plan</span>
                                <span className={styles.rowValue}>
                                    <span className={styles.planName}>{loadingBilling ? "Loading…" : currentPlanName}</span>
                                    <span className={`${styles.pill} ${planStatusGood ? styles.pillGood : styles.pillWarn}`}>
                                        {planStatus}
                                    </span>
                                </span>
                            </div>
                            {!isDemoMode && (
                                <div className={styles.row}>
                                    <span className={styles.rowLabel}>{dateLabel}</span>
                                    <span className={styles.rowValue}>{dateValue}</span>
                                </div>
                            )}
                        </div>

                        <div className={styles.plans}>
                            {plans.map((plan) => (
                                <div
                                    key={plan.id}
                                    className={`${styles.planCard} ${plan.current ? styles.planCurrent : ""}`}
                                >
                                    <div className={styles.planTop}>
                                        <span className={styles.planTitle}>{plan.name}</span>
                                        {plan.current ? (
                                            <span className={`${styles.pill} ${styles.pillGood}`}>Current plan</span>
                                        ) : plan.id === "pro" ? (
                                            <span className={styles.pill}>Most popular</span>
                                        ) : null}
                                    </div>
                                    <div className={styles.price}>
                                        {plan.price}
                                        <span>/month</span>
                                    </div>
                                    <p className={styles.tagline}>{plan.tagline}</p>
                                    <ul className={styles.features}>
                                        {plan.features.map((feature) => (
                                            <li key={feature}>
                                                <Check size={14} strokeWidth={2.25} aria-hidden="true" />
                                                <span>{feature}</span>
                                            </li>
                                        ))}
                                    </ul>
                                    <button
                                        type="button"
                                        className={plan.id === "pro" ? styles.primaryButton : styles.button}
                                        onClick={() => handleUpgrade(plan.id)}
                                        disabled={checkoutDisabled || plan.current}
                                    >
                                        {plan.current ? "Current plan" : startingCheckout ? "Redirecting…" : plan.cta}
                                    </button>
                                </div>
                            ))}
                        </div>

                        {isFree && (
                            <p className={styles.footnote}>
                                {trialActive
                                    ? `Your free trial ends on ${formatDate(billing.trialEndsAt)}. Choose Starter or Pro to keep using Cobrai without interruption.`
                                    : "Your free trial has ended. Choose Starter or Pro to keep using Cobrai with your live data."}
                            </p>
                        )}
                    </section>

                    <div className={styles.split}>
                    {/* Support */}
                    <section id="support" className={styles.section}>
                        <div className={styles.sectionHead}>
                            <div>
                                <h2 className={styles.sectionTitle}>Support</h2>
                                <p className={styles.sectionText}>We reply within 24 hours.</p>
                            </div>
                        </div>

                        <div className={`${styles.panel} ${styles.form}`}>
                            <label className={styles.field}>
                                <span>Email</span>
                                <input
                                    type="email"
                                    placeholder="you@company.com"
                                    className={styles.input}
                                    value={supportEmail}
                                    onChange={(e) => setSupportEmail(e.target.value)}
                                />
                            </label>
                            <label className={styles.field}>
                                <span>Message</span>
                                <textarea
                                    placeholder="Tell us what you need help with…"
                                    className={styles.textarea}
                                    rows={4}
                                    value={supportRequest}
                                    onChange={(e) => setSupportRequest(e.target.value)}
                                />
                            </label>
                            <div className={styles.formFooter}>
                                <span className={styles.formMessage} role="status">{supportMessage}</span>
                                <button
                                    type="button"
                                    className={styles.primaryButton}
                                    onClick={handleSendSupportRequest}
                                    disabled={sendingSupport || !firebaseUser}
                                >
                                    {sendingSupport ? "Sending…" : "Send message"}
                                </button>
                            </div>
                        </div>
                    </section>

                    {/* Legal */}
                    <section id="legal" className={styles.section}>
                        <div className={styles.sectionHead}>
                            <div>
                                <h2 className={styles.sectionTitle}>Legal</h2>
                            </div>
                        </div>
                        <div className={styles.panel}>
                            {LEGAL_LINKS.map((link) => (
                                <button
                                    key={link.type}
                                    type="button"
                                    className={styles.linkRow}
                                    onClick={() => setLegalModal(link.type)}
                                >
                                    <span>{link.label}</span>
                                    <span className={styles.linkHint}>View</span>
                                </button>
                            ))}
                        </div>
                    </section>
                    </div>
                </div>
            </main>

            {legalModal && (
                <div className={styles.modalBackdrop} onClick={() => setLegalModal(null)}>
                    <div
                        className={styles.modal}
                        role="dialog"
                        aria-modal="true"
                        aria-label={LEGAL_LINKS.find((l) => l.type === legalModal)?.label}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div className={styles.modalHead}>
                            <h2>{LEGAL_LINKS.find((l) => l.type === legalModal)?.label}</h2>
                            <button
                                type="button"
                                className={styles.modalClose}
                                onClick={() => setLegalModal(null)}
                                aria-label="Close"
                            >
                                ×
                            </button>
                        </div>
                        <div className={styles.modalBody}>
                            <div
                                {...{
                                    name: "termly-embed",
                                    "data-id": TERM_IDS[legalModal],
                                }}
                            />
                        </div>
                    </div>
                </div>
            )}
        </>
    );
}

export default function SettingsPage() {
    return (
        <Suspense fallback={null}>
            <SettingsPageContent />
        </Suspense>
    );
}