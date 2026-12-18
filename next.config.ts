import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV === "development"

/**
 * Security headers for every response. The CSP has no nonces: the app uses
 * Partial Prerendering, which a nonce-based CSP rules out, so inline scripts
 * stay allowed (see node_modules/next/dist/docs/app/guides/content-security-policy.md).
 * The browser only talks to this app: the backend, Bedrock, Amazon Location
 * and Shlau Agency are called from the server. Live video files and
 * thumbnails load from Shlau Agency's signed https links.
 */
const contentSecurityPolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' https:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  ...(isDev ? [] : ["upgrade-insecure-requests"]),
].join("; ")

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
]

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }]
  },
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  async redirects() {
    // The dashboard is the app's home; it sends signed-out visitors to sign-in.
    return [{ source: "/", destination: "/dashboard", permanent: false },
      // Step 2 of onboarding was removed; old links continue at the territory step.
      { source: "/onboarding/offer", destination: "/onboarding/territory", permanent: false }]
  },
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
