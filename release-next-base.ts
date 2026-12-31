import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Lets a verification build write to its own directory (NEXT_DIST_DIR=.next-verify) so it never
  // clobbers the running dev server's .next — the dev server no longer has to be stopped to build.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  serverExternalPackages: ['unpdf'],
  outputFileTracingIncludes: {
    '/api/nba/**': ['./node_modules/unpdf/package.json', './node_modules/unpdf/dist/**/*'],
    '/api/nba/deepside2/research': ['./private-data/deepside2/retained-nba-audit-6b116832-v3.json.gz'],
    '/api/ai/chat': ['./node_modules/unpdf/package.json', './node_modules/unpdf/dist/**/*'],
    '/api/finder/nba/deep-search': ['./node_modules/unpdf/package.json', './node_modules/unpdf/dist/**/*'],
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'midfield.mlbstatic.com',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'img.mlbstatic.com',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'a.espncdn.com',
        pathname: '/**',
      },
    ],
  },
};

export default nextConfig;
