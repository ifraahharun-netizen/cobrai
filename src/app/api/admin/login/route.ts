import { NextResponse } from "next/server";
import { isValidAdminSecret, setAdminCookie } from "@/lib/admin/auth";
import { ratelimit } from "@/lib/rateLimit";

export const runtime = "nodejs";

export async function POST(request: Request) {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    const { success } = await ratelimit.limit(`admin-login:${ip}`);
    if (!success) {
        return NextResponse.redirect(new URL("/admin/login?error=1", request.url), 303);
    }

    const formData = await request.formData();
    const secret = String(formData.get("secret") ?? "");

    if (!isValidAdminSecret(secret)) {
        return NextResponse.redirect(new URL("/admin/login?error=1", request.url), 303);
    }

    await setAdminCookie();
    return NextResponse.redirect(new URL("/admin/conversion", request.url), 303);
}
