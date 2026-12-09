/**
 * Saves a PostHog OAuth connection. When the person granted more than one
 * project, the connection waits in "choose_project" until they pick one, and
 * nothing is read until then.
 */
import { Prisma } from "@prisma/client";
import { decrypt, encrypt } from "@/lib/crypto";
import { oauthCookie } from "@/lib/integrations/oauthCookie";
import { prisma } from "@/lib/prisma";
import {
    POSTHOG_REFRESH_MARGIN_MS,
    isOauthCredentials,
    refreshPosthogToken,
    type PosthogOauthCredentials,
    type PosthogProject,
    type PosthogTokens,
} from "@/lib/usage/posthogOauth";
import type { PosthogCredentials } from "@/lib/usage/tools";

export const POSTHOG_COOKIE = oauthCookie("posthog_oauth");
export const CHOOSE_PROJECT = "choose_project";

function credentialsFor(tokens: PosthogTokens, projectId: string): PosthogOauthCredentials {
    return { region: tokens.region, projectId, apiKey: tokens.accessToken, expiresAt: tokens.expiresAt };
}

function accountName(project: PosthogProject) {
    return project.name;
}

/** Saves the tokens. Returns true when it's connected, false when a project must be chosen first. */
export async function savePosthogConnection(workspaceId: string, tokens: PosthogTokens, projects: PosthogProject[]) {
    const only = projects.length === 1 ? projects[0] : null;
    const data = {
        status: only ? "connected" : CHOOSE_PROJECT,
        accessTokenEnc: encrypt(JSON.stringify(credentialsFor(tokens, only?.id ?? ""))),
        refreshTokenEnc: tokens.refreshToken ? encrypt(tokens.refreshToken) : null,
        externalAccountId: only?.id ?? null,
        externalAccountName: only ? accountName(only) : null,
        connectedAt: new Date(),
        disconnectedAt: null,
        lastSyncError: null,
        lastSyncedAt: null,
        metadata: (only ? {} : { projects }) as Prisma.JsonObject,
    };
    await prisma.integration.upsert({
        where: { workspaceId_provider: { workspaceId, provider: "posthog" } },
        update: data,
        create: { workspaceId, provider: "posthog", ...data },
    });
    return Boolean(only);
}

/** The projects offered while a connection waits for a choice. */
export function projectChoices(metadata: unknown): PosthogProject[] {
    const projects = (metadata as { projects?: unknown } | null)?.projects;
    if (!Array.isArray(projects)) return [];
    return projects.filter(
        (p): p is PosthogProject => typeof p?.id === "string" && /^\d{1,12}$/.test(p.id) && typeof p?.name === "string"
    );
}

/** Finishes a "choose_project" connection. Returns false if that project wasn't offered. */
export async function choosePosthogProject(workspaceId: string, projectId: string) {
    const row = await prisma.integration.findUnique({
        where: { workspaceId_provider: { workspaceId, provider: "posthog" } },
        select: { status: true, accessTokenEnc: true, metadata: true },
    });
    if (row?.status !== CHOOSE_PROJECT || !row.accessTokenEnc) return false;
    const project = projectChoices(row.metadata).find((p) => p.id === projectId);
    if (!project) return false;

    const credentials = JSON.parse(decrypt(row.accessTokenEnc)) as PosthogCredentials;
    const { count } = await prisma.integration.updateMany({
        where: { workspaceId, provider: "posthog", status: CHOOSE_PROJECT, accessTokenEnc: row.accessTokenEnc },
        data: {
            status: "connected",
            accessTokenEnc: encrypt(JSON.stringify({ ...credentials, projectId })),
            externalAccountId: project.id,
            externalAccountName: accountName(project),
            metadata: {} as Prisma.JsonObject,
        },
    });
    return count === 1;
}

/**
 * For the usage sync: OAuth credentials with an access token that is good for
 * a while yet, refreshing and saving it if needed. Returns the encrypted value
 * now stored, so the sync can check its connection is still the same at the end.
 */
export async function freshPosthogCredentials(
    workspaceId: string,
    accessTokenEnc: string,
    credentials: PosthogCredentials
): Promise<{ credentials: PosthogCredentials; accessTokenEnc: string }> {
    if (!isOauthCredentials(credentials)) return { credentials, accessTokenEnc };
    if (new Date(credentials.expiresAt).getTime() - POSTHOG_REFRESH_MARGIN_MS > Date.now()) {
        return { credentials, accessTokenEnc };
    }

    const row = await prisma.integration.findUnique({
        where: { workspaceId_provider: { workspaceId, provider: "posthog" } },
        select: { refreshTokenEnc: true },
    });
    if (!row?.refreshTokenEnc) return { credentials, accessTokenEnc };
    const tokens = await refreshPosthogToken(decrypt(row.refreshTokenEnc));
    const next = credentialsFor(tokens, credentials.projectId);
    const nextEnc = encrypt(JSON.stringify(next));
    await prisma.integration.updateMany({
        where: { workspaceId, provider: "posthog", status: "connected", accessTokenEnc },
        data: {
            accessTokenEnc: nextEnc,
            ...(tokens.refreshToken ? { refreshTokenEnc: encrypt(tokens.refreshToken) } : {}),
        },
    });
    return { credentials: next, accessTokenEnc: nextEnc };
}
