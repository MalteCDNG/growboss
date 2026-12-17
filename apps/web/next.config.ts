import type { NextConfig } from 'next';
import { resolve } from 'node:path';

const jobs = process.env.GROWBOSS_WEB_BUILD_JOBS;
if (jobs !== undefined && (!Number.isSafeInteger(Number(jobs)) || Number(jobs) < 1)) {
  throw new Error('GROWBOSS_WEB_BUILD_JOBS must be a positive integer');
}

const config: NextConfig = {
  ...(jobs && { experimental: { cpus: Number(jobs) } }),
  output: 'standalone',
  outputFileTracingRoot: resolve(process.cwd(), '../..'),
  transpilePackages: ['@growboss/contracts'],
  poweredByHeader: false,
};
export default config;
