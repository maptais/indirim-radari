import type { NextConfig } from "next";
import { buildNextSecurityHeaderRules } from "./src/lib/security-headers";

const isDevelopment = process.env.NODE_ENV === "development";
const isProduction =
  process.env.NODE_ENV === "production" || process.env.VERCEL === "1";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return buildNextSecurityHeaderRules({
      isDevelopment,
      supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
      upgradeInsecureRequests: isProduction,
      includeHsts: isProduction,
    });
  },
};

export default nextConfig;
