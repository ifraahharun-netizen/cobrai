import { NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { Resend } from "resend";

import { prisma } from "@/lib/prisma";
import { loadAtStake } from "@/lib/trial";
import { hasActiveSubscription, isOwnerExempt, parseExemptEmails, SYNC_PAUSE_AFTER_DAYS } from "@/lib/billing/access-rules";
import { buildTrialEmail, type TrialEmailStage } from "@/lib/billing/trialEmail";
import { trackConversion, type ConversionEventName } from "@/lib/billing/conversion";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

const DAY_MS = 24 * 60 * 60 * 1000;
/** Send the reminder once, when the trial has this many days or fewer left. */
const REMIND_WITHIN_DAYS = 3;
/** "Trial has ended": sent once, up to this many days after the end (if a run was missed). */
const ENDED_WITHIN_DAYS = 3;
/** Follow-up: a week after the end, sent once within this window. */
const FOLLOWUP_AFTER_DAYS = 7;
const FOLLOWUP_WITHIN_DAYS = 3;

/** Where each email is recorded as sent, so it goes once. */
const SENT_EVENT: Record<Exclude<TrialEmailStage, "ending">, ConversionEventName> = {
    ended: "trial_ended_email_sent",
    followup: "trial_followup_email_sent",
};
const FROM = "Cobrai <support@cobrai.uk>";

function isAuthorised(req: Request) {
    const secret = process.env.CRON_SECRET?.trim();
    if (!secret) return false;
    const header = req.headers.get("authorization") || "";
    const received = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    const a = Buffer.from(received);
    const b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
}

/*
 * Daily (Vercel Cron, see vercel.json). Emails each workspace owner once at
 * each step: about 3 days before the free trial ends, on the day it ends, and
 * a week after. Each email shows what's at stake in their business. Skips
 * paying, exempt and already-emailed workspaces. Only sends when
 * EMAIL_DELIVERY_ENABLED=true, so previews and local runs don't email.
 */
export async function GET(req: Request) {
    if (!isAuthorised(req)) {
        return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }

    const deliveryEnabled = process.env.EMAIL_DELIVERY_ENABLED === "true" && Boolean(process.env.RESEND_API_KEY);
    const now = new Date();
    const exempt = parseExemptEmails(process.env.BILLING_EXEMPT_EMAILS);
    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://cobrai.uk";
    const resend = deliveryEnabled ? new Resend(process.env.RESEND_API_KEY) : null;

    const select = {
        id: true,
        ownerEmail: true,
        currency: true,
        trialEndsAt: true,
        stripeSubscriptions: {
            orderBy: { updatedAt: "desc" as const },
            take: 5,
            select: { status: true, currentPeriodEnd: true, endedAt: true },
        },
    };

    const ago = (days: number) => new Date(now.getTime() - days * DAY_MS);
    const [ending, ended, followup] = await Promise.all([
        prisma.workspace.findMany({
            where: { trialEndsAt: { gt: now, lte: new Date(now.getTime() + REMIND_WITHIN_DAYS * DAY_MS) }, trialEndingEmailSentAt: null },
            select,
            take: 200,
        }),
        prisma.workspace.findMany({
            where: {
                trialEndsAt: { gt: ago(ENDED_WITHIN_DAYS), lte: now },
                conversionEvents: { none: { name: SENT_EVENT.ended } },
            },
            select,
            take: 200,
        }),
        prisma.workspace.findMany({
            where: {
                trialEndsAt: { gt: ago(FOLLOWUP_AFTER_DAYS + FOLLOWUP_WITHIN_DAYS), lte: ago(FOLLOWUP_AFTER_DAYS) },
                conversionEvents: { none: { name: SENT_EVENT.followup } },
            },
            select,
            take: 200,
        }),
    ]);

    const results = {
        deliveryEnabled,
        ending: { candidates: ending.length, sent: 0, skipped: 0, failed: 0 },
        ended: { candidates: ended.length, sent: 0, skipped: 0, failed: 0 },
        followup: { candidates: followup.length, sent: 0, skipped: 0, failed: 0 },
    };

    const batches: Array<[TrialEmailStage, typeof ending]> = [
        ["ending", ending],
        ["ended", ended],
        ["followup", followup],
    ];

    for (const [stage, workspaces] of batches) {
        const counts = results[stage];
        for (const ws of workspaces) {
            const email = ws.ownerEmail?.trim();
            if (
                !email ||
                !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
                isOwnerExempt(email, exempt) ||
                hasActiveSubscription(ws.stripeSubscriptions, now)
            ) {
                counts.skipped += 1;
                continue;
            }

            const stake = await loadAtStake(ws.id, now);
            const daysRemaining = Math.max(1, Math.ceil(((ws.trialEndsAt?.getTime() ?? now.getTime()) - now.getTime()) / DAY_MS));
            // The real deadline: the trial end (reminder) or when live syncing stops.
            const endsAt = ws.trialEndsAt?.getTime() ?? now.getTime();
            const deadlineAt = new Date(stage === "ending" ? endsAt : endsAt + SYNC_PAUSE_AFTER_DAYS * DAY_MS);
            const message = buildTrialEmail(stage, {
                deadline: deadlineAt.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "Europe/London" }),
                daysRemaining,
                currency: (ws.currency || "GBP").toUpperCase(),
                appUrl,
                atRiskMinor: stake.atRiskMinor,
                atRiskAccounts: stake.atRiskAccounts,
                failedPaymentsMinor: stake.failedPaymentsMinor,
                failedPayments: stake.failedPayments,
                topAccounts: stake.topAccounts,
            });

            if (!resend) {
                counts.skipped += 1;
                continue;
            }

            try {
                const { error } = await resend.emails.send({
                    from: FROM,
                    to: email,
                    replyTo: process.env.COBRAI_SUPPORT_EMAIL || "cobrai@cobrai.uk",
                    subject: message.subject,
                    html: message.html,
                    text: message.text,
                });
                if (error) throw new Error(error.message);

                const hasData = stake.atRiskMinor + stake.failedPaymentsMinor > 0;
                if (stage === "ending") {
                    await prisma.workspace.update({ where: { id: ws.id }, data: { trialEndingEmailSentAt: now } });
                    await trackConversion(ws.id, "trial_email_sent", { daysRemaining, hasData });
                } else {
                    // Recorded directly (not via trackConversion, which never throws),
                    // so a failed write is logged rather than silently re-sending tomorrow.
                    await prisma.conversionEvent.create({
                        data: { workspaceId: ws.id, name: SENT_EVENT[stage], data: { hasData } },
                    });
                }
                counts.sent += 1;
            } catch (error) {
                counts.failed += 1;
                console.error(`[cron/trial-reminders] ${stage} email for workspace ${ws.id} failed:`, error);
            }
        }
    }

    return NextResponse.json({ ok: true, ...results });
}
