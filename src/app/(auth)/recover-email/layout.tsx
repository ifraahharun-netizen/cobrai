import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "Find your account email" };

export default function RecoverEmailLayout({ children }: { children: ReactNode }) {
    return children;
}
