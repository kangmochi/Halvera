import type { Metadata } from "next";
import { SolanaProviders } from "@/components/SolanaProviders";
import "./globals.css";

export const metadata: Metadata = {
  title: "Halvera — Solana Execution-Delay Alpha-Decay Workbench",
  description:
    "Execution-delay alpha-decay workbench and slippage-gated Jupiter swap terminal for Solana long-tail tokens.",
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
