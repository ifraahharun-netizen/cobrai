import { NextResponse } from "next/server";
import { posthogClientMetadata } from "@/lib/usage/posthogOauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Cobrai's OAuth client for PostHog: PostHog fetches this from the client_id
 * URL. client_id must equal the address it was fetched from, so it's built
 * from this request's own origin.
 */
export function GET(req: Request) {
    return NextResponse.json(posthogClientMetadata(new URL(req.url).origin), {
        headers: { "Cache-Control": "public, max-age=300" },
    });
}
