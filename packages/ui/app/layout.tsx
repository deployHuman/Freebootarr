import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { BRAND } from "./brand";

export const metadata: Metadata = {
  title: BRAND.displayName,
  description: "Find it, fetch it, file it: new music discovered, movies downloaded, TV sorted, every decision explained.",
  applicationName: BRAND.displayName,
  // `favicon.ico` is added by convention and cannot be declared here without a
  // duplicate link. The other two are declared so they survive this object:
  // Next drops the file-convention icons once `icons` is set.
  icons: {
    icon: [{ url: "/icon.svg", type: "image/svg+xml" }],
    apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
    other: [{ rel: "mask-icon", url: "/safari-pinned-tab.svg", color: BRAND.brass }],
  },
};

export const viewport: Viewport = {
  themeColor: BRAND.background,
  colorScheme: "dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
