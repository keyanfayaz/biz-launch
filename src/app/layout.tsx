import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: "Biz Launch",
  description: "Profiles of real local businesses, and insights for yours.",
};

const NAV = [
  { href: "/", label: "Dashboard" },
  { href: "/my-business", label: "My business" },
  { href: "/explore", label: "Explore" },
  { href: "/network", label: "Network" },
  { href: "/analyses/new", label: "New analysis" },
  { href: "/how-it-works", label: "How it works" },
];

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col bg-zinc-50 text-zinc-900">
        <header className="border-b border-zinc-200 bg-white">
          <nav className="mx-auto flex max-w-7xl items-center gap-6 px-6 py-3">
            <Link href="/" className="font-semibold tracking-tight">
              Biz Launch
            </Link>
            <div className="flex gap-4 text-sm text-zinc-600">
              {NAV.map((n) => (
                <Link key={n.href} href={n.href} className="hover:text-zinc-900">
                  {n.label}
                </Link>
              ))}
            </div>
          </nav>
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-6 py-6">{children}</main>
        <footer className="border-t border-zinc-200 bg-white px-6 py-3 text-xs text-zinc-500">
          Place data: © OpenStreetMap contributors (ODbL), Overture Maps Foundation (CDLA-Permissive-2.0), Google.
          Web data via Tavily. Analysis by Claude.
        </footer>
      </body>
    </html>
  );
}
