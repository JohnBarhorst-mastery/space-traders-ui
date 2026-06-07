import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { Suspense } from "react";
import MainNav, { MainNavFallback } from "@/components/navigation/MainNav";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Space Traders",
  description: "Space Traders fleet management dashboard",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
        <header className="border-b border-zinc-800 px-6 py-4 flex items-center justify-between shrink-0">
          <Link
            href="/"
            className="flex items-center gap-3 hover:opacity-80 transition-opacity"
          >
            <span className="text-green-400 text-xl" aria-hidden>
              ✦
            </span>
            <span className="font-mono text-lg font-semibold tracking-widest uppercase text-zinc-100">
              Space Traders
            </span>
          </Link>
          <div className="font-mono text-xs text-zinc-500 tracking-wider uppercase">
            v2.3.0
          </div>
        </header>
        <div className="max-w-6xl w-full mx-auto px-6">
          <Suspense fallback={<MainNavFallback />}>
            <MainNav />
          </Suspense>
        </div>
        {children}
      </body>
    </html>
  );
}
