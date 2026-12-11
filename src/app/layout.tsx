import type { Metadata } from "next";
import { SolanaProviders } from "@/components/SolanaProviders";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL ?? "https://halvera.vercel.app"),
  title: "halvera — Solana Execution-Delay Alpha-Decay Workbench",
  description:
    "Execution-delay alpha-decay workbench and slippage-gated Jupiter swap terminal for Solana long-tail tokens.",
  icons: {
    icon: [
      { url: "/brand/halvera-icon-night.svg", media: "(prefers-color-scheme: dark)" },
      { url: "/brand/halvera-icon-day.svg", media: "(prefers-color-scheme: light)" },
    ],
    apple: "/brand/halvera-icon-night.png",
  },
  openGraph: {
    title: "halvera — Solana Execution-Delay Alpha-Decay Workbench",
    description:
      "Execution-delay alpha-decay workbench and slippage-gated Jupiter swap terminal for Solana long-tail tokens.",
    images: [{ url: "/brand/halvera-banner-night.png", width: 1600, height: 900, alt: "halvera" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "halvera — Solana Execution-Delay Alpha-Decay Workbench",
    description:
      "Execution-delay alpha-decay workbench and slippage-gated Jupiter swap terminal for Solana long-tail tokens.",
    images: ["/brand/halvera-banner-night.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#06090e] text-slate-200 antialiased">
        <SolanaProviders>{children}</SolanaProviders>
      </body>
    </html>
  );
}
