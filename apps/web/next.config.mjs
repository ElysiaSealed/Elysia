/** @type {import('next').NextConfig} */
const nextConfig = {
  // The design's motion script manipulates the DOM once on mount; StrictMode (double effects in dev) would run it twice.
  reactStrictMode: false,
  transpilePackages: ['@elysia/api-client'],
  // API fixtures live in docs/ (outside apps/web), so file tracing uses the monorepo root.
  outputFileTracingRoot: new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
}

export default nextConfig
