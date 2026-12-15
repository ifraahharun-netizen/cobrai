import Link from "next/link";
import { Check } from "lucide-react";
import {
    PRO_PLAN_FEATURES,
    PRO_PLAN_INTRO,
    STARTER_PLAN_FEATURES,
    STARTER_PLAN_INTRO,
} from "@/lib/billing/planFeatures";
import type { Metadata } from "next";
import styles from "./pricing.module.css";

export const metadata: Metadata = {
    title: "Pricing",
    description: "Starter £99/month, Pro £299/month. Start with a 14-day free Pro trial, no card needed.",
};

const PLANS = [
    {
        name: "Starter plan",
        price: "£99",
        intro: STARTER_PLAN_INTRO,
        features: STARTER_PLAN_FEATURES,
        featured: false,
    },
    {
        name: "Pro plan",
        price: "£299",
        intro: PRO_PLAN_INTRO,
        features: PRO_PLAN_FEATURES,
        featured: true,
    },
];

export default function PricingPage() {
    return (
        <section className={styles.page}>
            <div className={styles.header}>
                <h1 className={styles.title}>
                    Simple pricing for <em>serious</em> retention
                </h1>
                <p className={styles.subtitle}>
                    Find churn early, act on it with Claude, and protect your recurring revenue.
                </p>
            </div>

            <div className={styles.grid}>
                {PLANS.map((plan) => (
                    <div
                        key={plan.name}
                        className={`${styles.card} ${plan.featured ? styles.featured : ""}`}
                    >
                        {plan.featured && <span className={styles.badge}>Most popular</span>}

                        <div className={styles.top}>
                            <p className={styles.planName}>{plan.name}</p>
                            <div className={styles.priceRow}>
                                <span className={styles.price}>{plan.price}</span>
                                <span className={styles.per}>per month</span>
                            </div>
                            <p className={styles.billed}>Billed monthly. Cancel anytime.</p>
                            <Link
                                href="/signup"
                                className={plan.featured ? styles.buttonPrimary : styles.button}
                            >
                                Start free trial
                            </Link>
                        </div>

                        <div className={styles.bottom}>
                            <p className={styles.featuresLabel}>Features</p>
                            <p className={styles.intro}>{plan.intro}</p>
                            <ul className={styles.list}>
                                {plan.features.map((feature) => (
                                    <li key={feature} className={styles.item}>
                                        <span className={styles.check} aria-hidden="true">
                                            <Check size={11} strokeWidth={3} />
                                        </span>
                                        {feature}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    </div>
                ))}
            </div>

            <p className={styles.note}>14-day free Pro trial · No card needed · Cancel anytime</p>
        </section>
    );
}
