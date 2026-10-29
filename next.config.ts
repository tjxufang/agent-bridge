import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@neondatabase/serverless"],
  outputFileTracingIncludes: {
    "/og": ["./src/assets/fonts/og-sans-subset.ttf"],
  },
};

export default nextConfig;
