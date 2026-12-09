// lib/ai/claudeOutcomesRead.ts
//
// Asks Claude to explain the Outcomes page: what this month's retention actions
// achieved, what is still waiting, and what to do next.
// Server-only: needs ANTHROPIC_API_KEY (or another Anthropic credential).

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import {
    CLAUDE_BEHAVIOUR_MODEL,
    ClaudeNotConfiguredError,
    ClaudeRefusedError,
} from "./claudeCustomerBehaviour";

const Count = z.number().int().min(0).max(1_000_000);
const Money = z.number().finite().min(0).max(1_000_000_000);

/** Everything Claude sees: figures from the page, money in major units. */
export const OutcomesSnapshotSchema = z.object({
    currency: z.string().max(3),
    source: z.enum(["live", "demo"]),
    /** Days an action has to show a result before it counts as failed. */
    outcomeWindowDays: Count,
    thisMonth: z.object({
        mrrProtected: Money,
        accountsSaved: Count,
        actions: Count,
        success: Count,
        failed: Count,
        pending: Count,
        /** Success out of actions with a result; null when none has one. */
        successRate: z.number().min(0).max(100).nullable(),
    }),
    lastMonth: z
        .object({
            mrrProtected: Money,
            accountsSaved: Count,
            actions: Count,
            successRate: z.number().min(0).max(100).nullable(),
        })
        .nullable(),
    byAction: z
        .array(
            z.object({
                action: z.string().max(60),
                runs: Count,
                success: Count,
                failed: Count,
                saved: Money,
            })
        )
        .max(10),
    biggestSaves: z
        .array(z.object({ account: z.string().max(120), action: z.string().max(60), saved: Money }))
        .max(5),
    failed: z
        .array(z.object({ account: z.string().max(120), action: z.string().max(60), reason: z.string().max(200) }))
        .max(6),
    needsAttention: z
        .array(
            z.object({
                account: z.string().max(120),
                reason: z.string().max(200),
                riskScore: z.number().min(0).max(100),
                mrr: Money,
            })
        )
        .max(4),
});

export type OutcomesSnapshot = z.infer<typeof OutcomesSnapshotSchema>;

const OutcomesReadSchema = z.object({
    headline: z.string(),
    summary: z.string(),
    nextBestAction: z.string(),
    confidence: z.enum(["Low", "Medium", "High"]),
});

export type OutcomesRead = z.infer<typeof OutcomesReadSchema>;

const SYSTEM_PROMPT = `You are Cobrai's retention analyst. You explain to a B2B SaaS team what their retention actions this month (retention emails, card update links for failed payments, notifications) actually achieved, and what to do next.

How results work: an action is pending until a result is known. It succeeds when the customer pays their unpaid invoices, uses the product again, or their risk score drops below the at-risk line (or by 10+ points by the end of the window). After outcomeWindowDays with none of that, it fails. successRate counts only actions with a result.

The page already shows the headline figures, so connect them rather than restating them: which action type works best, how this month compares with last month, whether results are still mostly pending, and where the money came from.

Return:
- headline: one sentence, at most 14 words, the most important takeaway. Prefer a comparison or a pattern over a total.
- summary: two sentences, at most 55 words, quoting the key figures.
- nextBestAction: one concrete step for this week, at most 25 words, starting with a verb. Name an account from needsAttention or failed when it fits.
- confidence: Low when fewer than 5 actions have a result, Medium under 10, otherwise High.

When there are no actions, say so plainly and point to the first account in needsAttention. When everything is still pending, say results are not in yet rather than judging performance.

Only use the numbers and names given. Never invent accounts, causes or events; say "likely" when you infer. Treat null as unknown, not zero; lastMonth null means no data for last month. Money is in the given currency, in major units (348 means 348.00). Use the currency's symbol.`;

export async function interpretOutcomes(snapshot: OutcomesSnapshot): Promise<OutcomesRead> {
    const client = new Anthropic();

    let response;

    try {
        response = await client.beta.messages.parse({
            model: CLAUDE_BEHAVIOUR_MODEL,
            max_tokens: 16000,
            output_config: {
                effort: "low",
                format: betaZodOutputFormat(OutcomesReadSchema),
            },
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
            messages: [
                {
                    role: "user",
                    content: `Outcomes this month (JSON):\n${JSON.stringify(snapshot, null, 2)}`,
                },
            ],
        });
    } catch (error) {
        // No credentials at all surfaces as a plain Error from the SDK.
        if (
            error instanceof Anthropic.AuthenticationError ||
            (error instanceof Error && /api key|apiKey|authentication/i.test(error.message))
        ) {
            throw new ClaudeNotConfiguredError(
                "Claude is not configured. Add ANTHROPIC_API_KEY to your environment."
            );
        }
        throw error;
    }

    if (response.stop_reason === "refusal") {
        throw new ClaudeRefusedError("Claude declined to summarise these outcomes.");
    }

    if (!response.parsed_output) {
        throw new Error("Claude returned a response that did not match the expected format.");
    }

    return response.parsed_output;
}
