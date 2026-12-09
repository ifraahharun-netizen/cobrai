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

const twitterBlue = "#1d9bf0";

const tabs = [
    "Profile",
    "Manage Plan",
    "Support & Compliance",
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

    const [activeTab, setActiveTab] = useState("Profile");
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
            setActiveTab("Manage Plan");
        }

        // Email sending is set up on the Integrations page now; older links still point here.
        if (tab === "Email" || tab === "Integration" || section === "resend") {
            router.replace("/dashboard/integrations#resend");
            return;
        }

        if (checkout === "success") {
            setActiveTab("Manage Plan");
            setBillingMessage("Checkout completed successfully.");
        } else if (checkout === "cancelled") {
            setActiveTab("Manage Plan");
            setBillingMessage("Checkout was cancelled.");
        } else if (portal === "returned") {
            setActiveTab("Manage Plan");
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


    return (
        <>
            <main className={styles.page}>
                <div className={styles.shellNoSidebar}>
                    <section className={styles.main}>
                        <div className={styles.topBar}>
                            <div>
                                <h1 className={styles.title}>Settings</h1>
                            </div>
                        </div>

                        <div className={styles.inlineTabs}>
                            {tabs.map((tab) => (
                                <button
                                    key={tab}
                                    type="button"
                                    onClick={() => setActiveTab(tab)}
                                    className={`${styles.inlineTab} ${activeTab === tab ? styles.inlineTabActive : ""}`}
                                >
                                    {tab}
                                </button>
                            ))}
                        </div>

                        <div className={styles.contentGridFull}>
                            <div className={styles.column}>
                                {activeTab === "Profile" && (
                                    <section className={styles.card}>
                                        <div className={styles.cardHeader}>
                                            <div>
                                                <h3 className={styles.cardTitle}>Personal Information</h3>
                                            </div>

                                            {!isEditingProfile ? (
                                                <button
                                                    type="button"
                                                    className={styles.iconBtn}
                                                    onClick={handleStartEdit}
                                                    disabled={loadingUser || !firebaseUser}
                                                >
                                                    Edit
                                                </button>
                                            ) : (
                                                <div style={{ display: "flex", gap: 8 }}>
                                                    <button
                                                        type="button"
                                                        className={styles.iconBtn}
                                                        onClick={handleCancelEdit}
                                                        disabled={savingProfile}
                                                    >
                                                        Cancel
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={styles.iconBtn}
                                                        onClick={handleSaveProfile}
                                                        disabled={savingProfile}
                                                    >
                                                        {savingProfile ? "Saving..." : "Save"}
                                                    </button>
                                                </div>
                                            )}
                                        </div>

                                        {profileMessage && <p style={{ marginBottom: 12 }}>{profileMessage}</p>}

                                        <div className={styles.profileHeader}>
                                            <div className={styles.profileInfo}>
                                                <span className={styles.profileName}>
                                                    {loadingUser ? "Loading..." : form.name || "User"}
                                                </span>
                                                <span className={styles.profileSub}>
                                                    {loadingUser ? "" : workspaceName || "No company set"}
                                                </span>
                                                <span className={styles.profileSub}>
                                                    {loadingUser ? "" : form.role || "No role set"}
                                                </span>
                                                <span className={styles.profileSub}>
                                                    {loadingUser ? "" : form.location || "No location set"}
                                                </span>
                                            </div>
                                        </div>

                                        <div className={styles.infoGrid}>
                                            <div className={styles.field}>
                                                <span className={styles.label}>First and Last Name</span>
                                                {isEditingProfile ? (
                                                    <input
                                                        name="name"
                                                        value={form.name}
                                                        onChange={handleFieldChange}
                                                        className={styles.contactInput}
                                                    />
                                                ) : (
                                                    <span className={styles.value}>
                                                        {loadingUser ? "Loading..." : form.name || "—"}
                                                    </span>
                                                )}
                                            </div>
                                            <div className={styles.field}>
                                                <span className={styles.label}>Company Name</span>
                                                <span className={styles.value}>
                                                    {loadingUser ? "Loading..." : workspaceName || "—"}
                                                </span>
                                            </div>
                                            <div className={styles.field}>
                                                <span className={styles.label}>Email</span>
                                                <span className={styles.value}>
                                                    {loadingUser ? "Loading..." : form.email || "—"}
                                                </span>
                                            </div>

                                            <div className={styles.field}>
                                                <span className={styles.label}>Role</span>
                                                {isEditingProfile ? (
                                                    <input
                                                        name="role"
                                                        value={form.role}
                                                        onChange={handleFieldChange}
                                                        className={styles.contactInput}
                                                    />
                                                ) : (
                                                    <span className={styles.value}>
                                                        {loadingUser ? "Loading..." : form.role || "—"}
                                                    </span>
                                                )}
                                            </div>

                                            <div className={styles.field}>
                                                <span className={styles.label}>Location</span>
                                                {isEditingProfile ? (
                                                    <input
                                                        name="location"
                                                        value={form.location}
                                                        onChange={handleFieldChange}
                                                        className={styles.contactInput}
                                                    />
                                                ) : (
                                                    <span className={styles.value}>
                                                        {loadingUser ? "Loading..." : form.location || "—"}
                                                    </span>
                                                )}
                                            </div>
                                        </div>
                                    </section>
                                )}

                                {activeTab === "Manage Plan" && (
                                    <section className={styles.card}>
                                        <div className={styles.cardHeader}>
                                            <div>
                                                <h3 className={styles.cardTitle}>Manage Plan</h3>
                                                <p className={styles.cardSubtext}>
                                                    {isDemoMode
                                                        ? "Demo workspace with full feature access. Billing is only needed when you choose a live plan."
                                                        : "View your current plan and billing details."}
                                                </p>
                                            </div>
                                        </div>

                                        {billingMessage && <p style={{ marginBottom: 12 }}>{billingMessage}</p>}

                                        <div className={styles.pricingSection}>
                                            <div
                                                className={styles.currentPlanCard}
                                                style={{
                                                    display: "flex",
                                                    flexDirection: "column",
                                                    gap: 20,
                                                    padding: 24,
                                                }}
                                            >
                                                <div
                                                    className={styles.currentPlanTop}
                                                    style={{
                                                        display: "flex",
                                                        alignItems: "flex-start",
                                                        justifyContent: "space-between",
                                                        gap: 16,
                                                        flexWrap: "wrap",
                                                    }}
                                                >
                                                    <div
                                                        className={styles.currentPlanInfo}
                                                        style={{
                                                            display: "flex",
                                                            flexDirection: "column",
                                                            gap: 8,
                                                            minWidth: 0,
                                                        }}
                                                    >
                                                        <span className={styles.currentPlanLabel} style={{ margin: 0, lineHeight: 1.2 }}>
                                                            Current Plan
                                                        </span>

                                                        <h3 className={styles.currentPlanName} style={{ margin: 0, lineHeight: 1.1 }}>
                                                            {loadingBilling ? "Loading..." : currentPlanName}
                                                        </h3>
                                                    </div>

                                                    <span
                                                        className={
                                                            isDemoMode || (isFree && trialActive) || billing.hasBilling
                                                                ? styles.statusConnected
                                                                : styles.statusDisconnected
                                                        }
                                                        style={{
                                                            alignSelf: "flex-start",
                                                            whiteSpace: "nowrap",
                                                        }}
                                                    >
                                                        {loadingBilling
                                                            ? "Checking..."
                                                            : isDemoMode
                                                                ? "Demo access"
                                                                : isFree && trialActive
                                                                    ? `Trial: ${trialDaysLeft} day${trialDaysLeft === 1 ? "" : "s"} left`
                                                                    : isFree
                                                                        ? "Trial expired"
                                                                        : billing.hasBilling && billing.billingStatus
                                                                            ? formatBillingStatus(billing.billingStatus)
                                                                            : "No active billing"}
                                                    </span>
                                                </div>

                                                <div
                                                    className={styles.currentPlanMetaGrid}
                                                    style={{
                                                        display: "grid",
                                                        gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                                                        gap: 16,
                                                    }}
                                                >
                                                    <div
                                                        className={styles.currentPlanMetaItem}
                                                        style={{
                                                            display: "flex",
                                                            flexDirection: "column",
                                                            gap: 6,
                                                            padding: "14px 16px",
                                                            border: "1px solid var(--tc-e8eaee, #e8eaee)",
                                                            borderRadius: 12,
                                                            background: "var(--tc-ffffff, #ffffff)",
                                                        }}
                                                    >
                                                        <span className={styles.currentPlanMetaLabel}>Renewal date</span>
                                                        <span className={styles.currentPlanMetaValue}>
                                                            {loadingBilling
                                                                ? "Loading..."
                                                                : isFree && billing.trialEndsAt
                                                                    ? formatDate(billing.trialEndsAt)
                                                                    : !isFree && billing.renewalDate
                                                                        ? formatDate(billing.renewalDate)
                                                                        : "—"}
                                                        </span>
                                                    </div>

                                                    <div
                                                        className={styles.currentPlanMetaItem}
                                                        style={{
                                                            display: "flex",
                                                            flexDirection: "column",
                                                            gap: 6,
                                                            padding: "14px 16px",
                                                            border: "1px solid var(--tc-e8eaee, #e8eaee)",
                                                            borderRadius: 12,
                                                            background: "var(--tc-ffffff, #ffffff)",
                                                        }}
                                                    >
                                                        <span className={styles.currentPlanMetaLabel}>Billing status</span>
                                                        <span className={styles.currentPlanMetaValue}>
                                                            {loadingBilling
                                                                ? "Loading..."
                                                                : isDemoMode
                                                                    ? "Demo mode active"
                                                                    : isFree && trialActive
                                                                        ? "Free trial active"
                                                                        : isFree
                                                                            ? "Trial expired"
                                                                            : billing.hasBilling && billing.billingStatus
                                                                                ? formatBillingStatus(billing.billingStatus)
                                                                                : "—"}
                                                        </span>
                                                    </div>
                                                </div>

                                                {!isDemoMode && (
                                                    <div
                                                        className={styles.currentPlanActions}
                                                        style={{
                                                            display: "flex",
                                                            justifyContent: "flex-start",
                                                            marginTop: 4,
                                                        }}
                                                    >
                                                        <button
                                                            type="button"
                                                            className={styles.pricingPrimaryBtn}
                                                            onClick={handleManageBilling}
                                                            disabled={openingPortal || loadingBilling || !billing.workspaceId}
                                                        >
                                                            {openingPortal ? "Opening..." : "Manage Billing"}
                                                        </button>
                                                    </div>
                                                )}
                                            </div>

                                            <div
                                                className={styles.pricingGrid}
                                                style={{
                                                    gap: 20,
                                                }}
                                            >
                                                <div
                                                    className={styles.pricingCard}
                                                    style={{
                                                        padding: 22,
                                                        borderRadius: 26,
                                                        border: "1px solid var(--tc-0f172a-8, rgba(15, 23, 42, 0.08))",
                                                        background: "var(--tc-ffffff, #ffffff)",
                                                    }}
                                                >
                                                    <div className={styles.planBadge}>Starter</div>

                                                    <div
                                                        className={styles.pricingSmallText}
                                                        style={{
                                                            marginTop: 10,
                                                            marginBottom: 14,
                                                            color: "var(--tc-0f172a, #0f172a)",
                                                            fontWeight: 650,
                                                        }}
                                                    >
                                                        Try free for 14 days
                                                    </div>

                                                    <div
                                                        className={styles.pricingCardTitle}
                                                        style={{
                                                            fontSize: "1.5rem",
                                                            lineHeight: 1.05,
                                                            letterSpacing: "-0.06em",
                                                        }}
                                                    >
                                                        Spot churn risk early and prioritise the customers that matter most.
                                                    </div>

                                                    <div
                                                        className={styles.pricingDescription}
                                                        style={{
                                                            fontSize: "0.88rem",
                                                            lineHeight: 1.5,
                                                        }}
                                                    >
                                                        For SaaS teams that need a clear customer list, risk scoring, revenue visibility, and guided retention actions.
                                                    </div>

                                                    <div className={styles.pricingRow}>
                                                        <div className={styles.pricingAmount}>£99</div>
                                                        <div className={styles.pricingInterval}>/month</div>
                                                    </div>

                                                    <div className={styles.pricingDivider} />

                                                    <ul className={styles.pricingFeatures}>
                                                        {[
                                                            "AI-powered churn insights",
                                                            "Complete customer list ranked by risk score and MRR",
                                                            "Customer health scoring",
                                                            "Limited AI-generated retention emails",
                                                            "MRR and churn trend charts",
                                                            "Limited visibility into MRR drivers",
                                                            "Limited visibility into churn drivers",
                                                        ].map((feature) => (
                                                            <li
                                                                key={feature}
                                                                style={{
                                                                    display: "flex",
                                                                    alignItems: "flex-start",
                                                                    gap: 10,
                                                                }}
                                                            >
                                                                <span
                                                                    style={{
                                                                        width: 18,
                                                                        height: 18,
                                                                        minWidth: 18,
                                                                        borderRadius: 999,
                                                                        background: "var(--tc-1d9bf0-10, rgba(29, 155, 240, 0.10))",
                                                                        display: "inline-flex",
                                                                        alignItems: "center",
                                                                        justifyContent: "center",
                                                                        marginTop: 2,
                                                                    }}
                                                                >
                                                                    <Check size={11} strokeWidth={3} color={twitterBlue} />
                                                                </span>
                                                                <span>{feature}</span>
                                                            </li>
                                                        ))}
                                                    </ul>

                                                    <button
                                                        type="button"
                                                        className={styles.pricingSecondaryBtn}
                                                        onClick={() => handleUpgrade("starter")}
                                                        disabled={
                                                            startingCheckout ||
                                                            loadingBilling ||
                                                            !firebaseUser ||
                                                            !billing.workspaceId ||
                                                            isStarter
                                                        }
                                                    >
                                                        {isStarter ? "Current Plan" : startingCheckout ? "Redirecting..." : "Choose Starter"}
                                                    </button>
                                                </div>

                                                <div
                                                    className={`${styles.pricingCard} ${styles.pricingCardFeatured}`}
                                                    style={{
                                                        position: "relative",
                                                        padding: 22,
                                                        borderRadius: 26,
                                                        border: "1px solid var(--tc-1d9bf0-16, rgba(29, 155, 240, 0.16))",
                                                        background: "linear-gradient(to bottom, var(--tc-1d9bf0-3, rgba(29,155,240,0.03)), var(--tc-ffffff, #ffffff))",
                                                        boxShadow: "0 10px 30px var(--ts-1d9bf0-6, rgba(29,155,240,0.06))",
                                                    }}
                                                >
                                                    <span
                                                        style={{
                                                            position: "absolute",
                                                            top: 18,
                                                            right: 18,
                                                            padding: "6px 10px",
                                                            borderRadius: 999,
                                                            background: twitterBlue,
                                                            color: "var(--tc-ffffff, #ffffff)",
                                                            fontSize: 10,
                                                            fontWeight: 700,
                                                            letterSpacing: "0.03em",
                                                        }}
                                                    >
                                                        MOST POPULAR
                                                    </span>

                                                    <div className={styles.planBadgeDark}>Pro</div>

                                                    <div
                                                        className={styles.pricingSmallText}
                                                        style={{
                                                            marginTop: 10,
                                                            marginBottom: 14,
                                                            color: "var(--tc-0f172a, #0f172a)",
                                                            fontWeight: 650,
                                                        }}
                                                    >
                                                        Try free for 14 days
                                                    </div>

                                                    <div
                                                        className={styles.pricingCardTitle}
                                                        style={{
                                                            fontSize: "1.5rem",
                                                            lineHeight: 1.05,
                                                            letterSpacing: "-0.06em",
                                                        }}
                                                    >
                                                        Forecast risk, recover failed payments, and scale retention.
                                                    </div>

                                                    <div
                                                        className={styles.pricingDescription}
                                                        style={{
                                                            fontSize: "0.88rem",
                                                            lineHeight: 1.5,
                                                        }}
                                                    >
                                                        For growing SaaS teams that want deeper AI intelligence, full driver visibility, and failed payment follow-up.
                                                    </div>

                                                    <div className={styles.pricingRow}>
                                                        <div className={styles.pricingAmount}>£299</div>
                                                        <div className={styles.pricingInterval}>/month</div>
                                                    </div>

                                                    <div className={styles.pricingDivider} />

                                                    <ul className={styles.pricingFeatures}>
                                                        {[
                                                            "Everything in Starter",
                                                            "Claude summaries and questions (500 a month)",
                                                            "Advanced MRR forecasting",
                                                            "Churn prediction and retention signals",
                                                            "Unlimited AI retention emails",
                                                            "Card update links for failed payments",
                                                            "Retention execution monitoring",
                                                            "Full visibility into MRR and churn drivers",
                                                            "Critical account prioritisation",
                                                        ].map((feature) => (
                                                            <li
                                                                key={feature}
                                                                style={{
                                                                    display: "flex",
                                                                    alignItems: "flex-start",
                                                                    gap: 10,
                                                                }}
                                                            >
                                                                <span
                                                                    style={{
                                                                        width: 18,
                                                                        height: 18,
                                                                        minWidth: 18,
                                                                        borderRadius: 999,
                                                                        background: "var(--tc-1d9bf0-10, rgba(29, 155, 240, 0.10))",
                                                                        display: "inline-flex",
                                                                        alignItems: "center",
                                                                        justifyContent: "center",
                                                                        marginTop: 2,
                                                                    }}
                                                                >
                                                                    <Check size={11} strokeWidth={3} color={twitterBlue} />
                                                                </span>
                                                                <span>{feature}</span>
                                                            </li>
                                                        ))}
                                                    </ul>

                                                    <button
                                                        type="button"
                                                        className={styles.pricingPrimaryBtn}
                                                        onClick={() => handleUpgrade("pro")}
                                                        disabled={
                                                            startingCheckout ||
                                                            loadingBilling ||
                                                            !firebaseUser ||
                                                            !billing.workspaceId ||
                                                            isPro
                                                        }
                                                    >
                                                        {isPro ? "Current Plan" : startingCheckout ? "Redirecting..." : "Upgrade to Pro"}
                                                    </button>
                                                </div>
                                            </div>

                                            {isFree && (
                                                <p className={styles.cardSubtext} style={{ marginTop: 12 }}>
                                                    {trialActive
                                                        ? `Your free trial ends on ${formatDate(
                                                            billing.trialEndsAt
                                                        )}. Choose Starter or Pro to keep using Cobrai without interruption.`
                                                        : "Your free trial has ended. Choose Starter or Pro to continue using Cobrai with your live workspace and billing data."}
                                                </p>
                                            )}
                                        </div>
                                    </section>
                                )}

                                {activeTab === "Support & Compliance" && (
                                    <section className={styles.card}>
                                        <div className={styles.contactSection}>
                                            <div className={styles.contactIntro}>
                                                <h2 className={styles.contactTitle}>Contact support</h2>
                                                <p className={styles.contactText}>
                                                    We’ll get back to you within 24 hours.
                                                </p>
                                            </div>

                                            <div className={styles.contactCard}>
                                                {supportMessage && <p style={{ marginBottom: 12 }}>{supportMessage}</p>}

                                                <div className={styles.contactField}>
                                                    <label className={styles.contactLabel}>Email</label>
                                                    <input
                                                        type="email"
                                                        placeholder="your@email.com"
                                                        className={styles.contactInput}
                                                        value={supportEmail}
                                                        onChange={(e) => setSupportEmail(e.target.value)}
                                                    />
                                                </div>

                                                <div className={styles.contactField}>
                                                    <label className={styles.contactLabel}>Message</label>
                                                    <textarea
                                                        placeholder="Describe your issue..."
                                                        className={styles.contactTextarea}
                                                        rows={5}
                                                        value={supportRequest}
                                                        onChange={(e) => setSupportRequest(e.target.value)}
                                                    />
                                                </div>

                                                <button
                                                    type="button"
                                                    className={styles.contactSubmit}
                                                    onClick={handleSendSupportRequest}
                                                    disabled={sendingSupport || !firebaseUser}
                                                >
                                                    {sendingSupport ? "Sending..." : "Send message"}
                                                </button>
                                            </div>
                                        </div>

                                        <div
                                            style={{
                                                marginTop: 24,
                                                paddingTop: 18,
                                                borderTop: "1px solid var(--tc-e8eaee, #e8eaee)",
                                                display: "flex",
                                                gap: 10,
                                                flexWrap: "wrap",
                                            }}
                                        >
                                            <button
                                                type="button"
                                                className={styles.iconBtn}
                                                onClick={() => setLegalModal("terms")}
                                            >
                                                Terms & Conditions
                                            </button>

                                            <button
                                                type="button"
                                                className={styles.iconBtn}
                                                onClick={() => setLegalModal("privacy")}
                                            >
                                                Privacy Policy
                                            </button>

                                            <button
                                                type="button"
                                                className={styles.iconBtn}
                                                onClick={() => setLegalModal("cookie")}
                                            >
                                                Cookie Policy
                                            </button>
                                        </div>
                                    </section>
                                )}
                            </div>
                        </div>
                    </section>
                </div>
            </main>

            {legalModal && (
                <div
                    style={{
                        position: "fixed",
                        inset: 0,
                        background: "var(--ts-0f172a-45, rgba(15, 23, 42, 0.45))",
                        backdropFilter: "blur(3px)",
                        zIndex: 1000,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        padding: 20,
                    }}
                    onClick={() => setLegalModal(null)}
                >
                    <div
                        style={{
                            width: "100%",
                            maxWidth: 820,
                            maxHeight: "85vh",
                            overflowY: "auto",
                            background: "var(--tc-ffffff, #ffffff)",
                            borderRadius: 24,
                            boxShadow: "0 24px 80px var(--ts-0f172a-18, rgba(15, 23, 42, 0.18))",
                            border: "1px solid var(--tc-0f172a-8, rgba(15, 23, 42, 0.08))",
                        }}
                        onClick={(e) => e.stopPropagation()}
                    >
                        <div
                            style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 16,
                                padding: "22px 24px",
                                borderBottom: "1px solid #e8eaee",
                                position: "sticky",
                                top: 0,
                                background: "var(--tc-ffffff, #ffffff)",
                                borderTopLeftRadius: 24,
                                borderTopRightRadius: 24,
                            }}
                        >
                            <h2
                                style={{
                                    margin: 0,
                                    fontSize: 18,
                                    fontWeight: 700,
                                    color: "var(--tc-111827, #111827)",
                                }}
                            >
                                {legalModal === "privacy"
                                    ? "Privacy Policy"
                                    : legalModal === "terms"
                                        ? "Terms & Conditions"
                                        : "Cookie Policy"}
                            </h2>

                            <button
                                type="button"
                                onClick={() => setLegalModal(null)}
                                style={{
                                    width: 40,
                                    height: 40,
                                    borderRadius: 999,
                                    border: "0",
                                    background: "var(--tc-f3f4f6, #f3f4f6)",
                                    color: "var(--tc-111827, #111827)",
                                    fontSize: 26,
                                    lineHeight: 1,
                                    cursor: "pointer",
                                }}
                                aria-label="Close"
                            >
                                ×
                            </button>
                        </div>

                        <div
                            style={{
                                padding: "22px 24px 28px",
                            }}
                        >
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