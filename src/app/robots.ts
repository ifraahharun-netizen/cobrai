import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
    return {
        rules: {
            userAgent: "*",
            allow: "/",
            // The app itself, sign-in flows and APIs aren't for search results.
            disallow: ["/dashboard", "/api/", "/admin", "/auth/"],
        },
        sitemap: "https://cobrai.uk/sitemap.xml",
    };
}
