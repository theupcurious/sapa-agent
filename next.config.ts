import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The page reads committed eval results at render time; make sure they ship with the function.
  outputFileTracingIncludes: {
    "/": ["./evals/results/*.json", "./CHANGELOG.md"],
  },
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
};

export default nextConfig;
