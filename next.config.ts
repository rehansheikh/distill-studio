import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // Lets the studio hide local-only features on Vercel, even if this was never set there.
  env: process.env.VERCEL ? { NEXT_PUBLIC_RUNTIME_MODE: 'vercel' } : {},
  images: {
    unoptimized: true,
  },
  // The dev badge would be captured in every frame of an MP4 rendered under `npm run dev`.
  devIndicators: false,
  // `next dev` only trusts localhost, but the MP4 exporter and browser tests open 127.0.0.1.
  allowedDevOrigins: ['127.0.0.1'],
  // Otherwise `next dev` writes an AGENTS.md into every contributor's checkout.
  agentRules: false,
  // Load the Edge-TTS WebSocket client natively; bundling breaks `ws`'s optional native addons.
  serverExternalPackages: ['msedge-tts'],
};

export default nextConfig;
