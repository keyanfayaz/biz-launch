import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Native modules run with Node's own require instead of being bundled.
  serverExternalPackages: ["@libsql/client", "libsql", "@duckdb/node-api"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
