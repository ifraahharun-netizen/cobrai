"use client";

import { signOut } from "firebase/auth";
import { getFirebaseAuth } from "@/lib/firebase.client";

/** Signs out of Firebase, then leaves the app for the homepage. */
export async function signOutAndLeave() {
    try {
        await signOut(getFirebaseAuth());
    } catch (error) {
        console.error("Sign out failed:", error);
    }
    window.location.assign("/");
}
