import "./globals.css";
import "./theme-dark.css";
import { THEME_BOOT_SCRIPT } from "@/lib/themeBoot";
import { DM_Sans, Tinos } from "next/font/google";
import Script from "next/script";
import type { Metadata } from "next";

const headingFont = DM_Sans({
    subsets: ["latin"],
    weight: ["500", "600"],
    variable: "--font-heading",
});

const bodyFont = Tinos({
    subsets: ["latin"],
    weight: ["400"],
    variable: "--font-body",
});

const SITE_DESCRIPTION =
    "Cobrai finds the customers about to churn, explains why with Claude, and helps you act before revenue drops.";

export const metadata: Metadata = {
    metadataBase: new URL("https://cobrai.uk"),
    title: {
        default: "Cobrai | Stop churn before revenue drops",
        template: "%s | Cobrai",
    },
    description: SITE_DESCRIPTION,

    // Safari reads favicon.ico and the PNGs; other browsers use the SVG.
    // ?v=2 makes browsers drop the old logo they cached.
    icons: {
        icon: [
            { url: "/favicon.ico?v=2", sizes: "any" },
            { url: "/favicon-32x32.png?v=2", sizes: "32x32", type: "image/png" },
            { url: "/favicon-16x16.png?v=2", sizes: "16x16", type: "image/png" },
            { url: "/icon.svg?v=2", type: "image/svg+xml" },
        ],
        shortcut: "/favicon.ico?v=2",
        apple: [{ url: "/apple-touch-icon.png?v=2", sizes: "180x180", type: "image/png" }],
    },

    // The preview image comes from app/opengraph-image.tsx.
    openGraph: {
        title: "Cobrai | Stop churn before revenue drops",
        description: SITE_DESCRIPTION,
        url: "https://cobrai.uk",
        siteName: "Cobrai",
        locale: "en_GB",
        type: "website",
    },
    twitter: {
        card: "summary_large_image",
        title: "Cobrai | Stop churn before revenue drops",
        description: SITE_DESCRIPTION,
    },
};

export default function RootLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    const firebasePublicConfig = {
        apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
        authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
        projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
        storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
        messagingSenderId:
            process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
        appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
    };

    return (
        <html
            lang="en"
            className={`${headingFont.variable} ${bodyFont.variable}`}
            suppressHydrationWarning
        >
            <head>
                {/* Dark mode before first paint, so there's no white flash. */}
                <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />

                <link
                    rel="stylesheet"
                    href="https://cdn-uicons.flaticon.com/uicons-regular-rounded/css/uicons-regular-rounded.css"
                />
                <link
                    rel="stylesheet"
                    href="https://cdn-uicons.flaticon.com/uicons-solid-rounded/css/uicons-solid-rounded.css"
                />
                <link
                    rel="stylesheet"
                    href="https://cdn-uicons.flaticon.com/uicons-thin-rounded/css/uicons-thin-rounded.css"
                />

                <Script
                    id="firebase-public-config"
                    strategy="beforeInteractive"
                    dangerouslySetInnerHTML={{
                        __html: `globalThis.__FIREBASE_CONFIG__=${JSON.stringify(
                            firebasePublicConfig
                        )};`,
                    }}
                />
            </head>

            <body>{children}</body>
        </html>
    );
}