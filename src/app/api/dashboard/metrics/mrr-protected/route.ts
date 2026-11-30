import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyFirebaseIdToken } from "@/lib/firebaseAdmin";
import { loadRecoveredRevenue } from "@/lib/retention/recoveredRevenue";
import { paymentRequiredResponse } from "@/lib/billing/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function getBearerToken(req: Request) {
    const h = req.headers.get("authorization") || "";
    const m = h.match(/^Bearer\s+(.+)$/i);
    return m?.[1] || null;
}

const WINDOW_DAYS = 30;

export async function GET(req: Request) {
    try {
        const token = getBearerToken(req);
        if (!token) {
            return NextResponse.json(
                { ok: false, error: "Missing Authorization Bearer token" },
                { status: 401 }
            );
        }

        const decoded = await verifyFirebaseIdToken(token);
        const firebaseUid = decoded.uid;

        const user = await prisma.user.findUnique({
            where: { firebaseUid },
            select: { workspaceId: true },
        });

        if (!user?.workspaceId) {
            return NextResponse.json(
                { ok: false, error: "No workspace for user" },
                { status: 404 }
            );
        }

        const workspaceId = user.workspaceId;

        // Billing: trial ended without a paid plan → 402.
        const locked = await paymentRequiredResponse(workspaceId);
        if (locked) return locked;


        // "Revenue saved" in the last 30 days (MINOR units of the workspace
        // currency). See loadRecoveredRevenue for what counts.
        const since = new Date(Date.now() - WINDOW_DAYS * 24 * 60 * 60 * 1000);
        const { currency, recoveries } = await loadRecoveredRevenue(workspaceId, since);

        const payments = recoveries.filter((r) => r.kind === "payment");
        const reversals = recoveries.filter((r) => r.kind === "cancellation");
        const sum = (rows: typeof recoveries) => rows.reduce((total, r) => total + r.amountMinor, 0);

        const recoveredInvoicesMinor = sum(payments);
        const reversedCancellationsMinor = sum(reversals);

        return NextResponse.json({
            ok: true,
            mrrProtected: recoveredInvoicesMinor + reversedCancellationsMinor,
            currency,
            windowDays: WINDOW_DAYS,
            breakdown: {
                recoveredInvoicesMinor,
                recoveredInvoices: payments.length,
                reversedCancellationsMinor,
                reversedCancellations: reversals.length,
            },
        });
    } catch (e: any) {
        console.error("dashboard/metrics/mrr-protected GET failed:", e);
        return NextResponse.json(
            { ok: false, error: "Failed to load MRR protected" },
            { status: 500 }
        );
    }
}