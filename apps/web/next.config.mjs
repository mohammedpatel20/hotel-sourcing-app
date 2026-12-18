// .mjs (not .ts): Next 15's next.config.ts loader needs the TS<7 JS API.
/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@hsa/shared"],
  output: "standalone",
  // FE: msw/browser has `node: null` in its exports map; it is only ever imported client-side (mock mode),
  // so stub it out of the server bundle.
  webpack: (config, { isServer }) => {
    if (isServer) config.resolve.alias = { ...config.resolve.alias, "msw/browser": false };
    return config;
  },
};

export default nextConfig;
