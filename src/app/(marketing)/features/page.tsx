import { permanentRedirect } from "next/navigation";

// The old features page lost its styles; the homepage covers the same ground.
// Kept as a redirect so links and search results still land somewhere useful.
export default function FeaturesPage() {
    permanentRedirect("/");
}
