import type { MetadataRoute } from "next";

const BASE = "https://cobrai.uk";

export default function sitemap(): MetadataRoute.Sitemap {
    return [
        { url: `${BASE}/`, changeFrequency: "weekly", priority: 1 },
        { url: `${BASE}/pricing`, changeFrequency: "monthly", priority: 0.8 },
        { url: `${BASE}/signup`, changeFrequency: "yearly", priority: 0.6 },
        { url: `${BASE}/login`, changeFrequency: "yearly", priority: 0.3 },
        { url: `${BASE}/privacy`, changeFrequency: "yearly", priority: 0.2 },
        { url: `${BASE}/terms`, changeFrequency: "yearly", priority: 0.2 },
        { url: `${BASE}/cookie-policy`, changeFrequency: "yearly", priority: 0.1 },
    ];
}
