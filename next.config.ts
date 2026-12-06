import type { NextConfig } from "next";

/**
 * R201 前后端分离：Next.js（:3000）为前端层。
 * rewrites 把 /api/* 代理到 backend-go（:3100）——浏览器零感知（同源相对路径），
 * 前端代码与生产同构；不使用 XTransformPort（那是跨端口透传通道，生产域名部署
 * 时改用反代或 NEXT_PUBLIC 直连均可，此处开发沙箱形态以服务器内部直连最稳）。
 */
const nextConfig: NextConfig = {
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: "http://127.0.0.1:3100/api/:path*",
      },
      {
        // 旧版完整管理面板（过渡期全能力入口）直达 backend-go :3100
        source: "/admin",
        destination: "http://127.0.0.1:3100/admin",
      },
    ];
  },
};

export default nextConfig;
