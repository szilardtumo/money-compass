import type { NextConfig } from 'next';

// Validate environment variables on build
import './src/lib/env';

const nextConfig: NextConfig = {
  logging: {
    fetches: {
      fullUrl: true,
    },
  },
  reactCompiler: true,
  cacheComponents: true,
  partialPrefetching: true,
  experimental: {
    agentUpgrade: 'security',
    // A WebKincstár Történet export of several years is over the default 1 MB
    serverActions: { bodySizeLimit: '10mb' },
  },
  redirects: async () => [{ source: '/', destination: '/dashboard', permanent: false }],
};

export default nextConfig;
