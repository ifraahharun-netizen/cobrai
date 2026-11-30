// Puts a drafted email together safely. No runtime imports, so it's unit-tested.

const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"')\]]+/gi;

export function linksIn(text: string): string[] {
    return (text.match(URL_PATTERN) ?? []).map((url) => url.replace(/[.,;:!?]+$/, ""));
}

/** Drops lines holding a link the user didn't supply: a drafted email must never carry an invented one. */
export function withoutUnknownLinks(text: string, allowedIn: string): string {
    const allowed = new Set(linksIn(allowedIn));
    return text
        .split("\n")
        .filter((line) => linksIn(line).every((url) => allowed.has(url)))
        .join("\n");
}

/** Body plus the workspace's own sign-off, whatever sign-off the draft came with. */
export function finishDraft(args: { body: string; allowedLinksIn: string; senderName: string; companyName: string }) {
    const signOff = `Best,\n${args.senderName}\n${args.companyName}`;
    const body = withoutUnknownLinks(args.body, args.allowedLinksIn)
        .replace(/\r\n/g, "\n")
        .replace(/\n+(?:best|best wishes|best regards|kind regards|regards|thanks|many thanks|cheers|sincerely),?\s*(?:\n[^\n]{0,60}){0,3}\s*$/i, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    const room = 2000 - signOff.length - 2;
    return `${body.slice(0, room).trimEnd()}\n\n${signOff}`;
}
