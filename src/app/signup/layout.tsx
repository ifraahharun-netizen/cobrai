import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "Start your free trial" };

export default function SignupLayout({ children }: { children: ReactNode }) {
    return children;
}
