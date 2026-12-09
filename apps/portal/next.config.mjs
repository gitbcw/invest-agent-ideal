import { PHASE_DEVELOPMENT_SERVER } from "next/constants.js";

/** @type {import('next').NextConfig} */
const nextConfig = (phase) => ({
  // Keep `next build` from replacing chunks used by a running dev server. 界面验证起隔离实例时
  // 用 PORTAL_NEXT_DIST_DIR 另指一个目录，多份实例互不抢占，也不碰正在运行的开发服务。
  distDir: process.env.PORTAL_NEXT_DIST_DIR ?? (phase === PHASE_DEVELOPMENT_SERVER ? ".next-dev" : ".next"),
  reactStrictMode: true,
  experimental: {
    serverComponentsExternalPackages: ["better-sqlite3", "bcryptjs"],
    serverActions: {
      bodySizeLimit: "2mb"
    }
  }
});

export default nextConfig;
