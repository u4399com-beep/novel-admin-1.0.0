import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "青阅文学 · 管理系统",
  description: "小说采集与站点管理控制台（前后端分离形态）",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
