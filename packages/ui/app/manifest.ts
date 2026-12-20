import type { MetadataRoute } from "next";
import { BRAND } from "./brand";

/** Static export, so the manifest is rendered at build time like the icons. */
export const dynamic = "force-static";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: BRAND.displayName,
    short_name: BRAND.displayName,
    description: "Find it, fetch it, file it: new music discovered, movies downloaded, TV sorted, every decision explained.",
    start_url: "/",
    display: "standalone",
    background_color: BRAND.background,
    theme_color: BRAND.background,
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
