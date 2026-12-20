/**
 * A static export, served by the API process.
 *
 * One process, one container, no CORS. The trade is no server components: every
 * page fetches `/api` on the client, which is the contract the server already
 * publishes.
 */
/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "export",
  trailingSlash: true,
  reactStrictMode: true,
  // `next dev` otherwise writes framework-generated instruction files inside a
  // package on every start. Keep those off so the repository has one source of
  // guidance instead of a generated copy nobody maintains.
  agentRules: false,
  experimental: {
    // `next dev` writes the rule block and upgrade reminders in two passes.
    agentUpgrade: false,
  },
  poweredByHeader: false,
  images: { unoptimized: true },
};

export default nextConfig;
