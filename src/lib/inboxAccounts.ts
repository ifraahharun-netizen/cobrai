import prisma from "@/lib/prisma";

/** A display name for a new account: the name given, else the email address. */
export function accountNameFor(email: string, name?: string | null) {
    const clean = String(name ?? "").replace(/[\r\n<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
    return clean || email;
}

/**
 * Adds an email address to the workspace's accounts, or finds the account that
 * already has it. Inbox emails to and from that address with no account yet
 * are linked to it, so the conversation shows the account straight away.
 */
export async function addContactToAccounts(workspaceId: string, email: string, name?: string | null) {
    const address = email.trim().toLowerCase();
    const existing = await prisma.customer.findFirst({
        where: { workspaceId, email: { equals: address, mode: "insensitive" } },
        select: { id: true, name: true },
    });
    const customer =
        existing ??
        (await prisma.customer.create({
            data: { workspaceId, name: accountNameFor(address, name), email: address, status: "active" },
            select: { id: true, name: true },
        }));

    await prisma.inboxMessage.updateMany({
        where: {
            workspaceId,
            customerId: null,
            OR: [
                { direction: "inbound", fromEmail: { equals: address, mode: "insensitive" } },
                { direction: "outbound", toEmail: { equals: address, mode: "insensitive" } },
            ],
        },
        data: { customerId: customer.id },
    });

    return { id: customer.id, name: customer.name, created: !existing };
}
