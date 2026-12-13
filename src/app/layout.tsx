import type { Metadata, Viewport } from "next";
import {
  Crimson_Pro,
  Gloock,
  IBM_Plex_Mono,
  Work_Sans,
} from "next/font/google";
import { SolanaProviders } from "@/components/SolanaProviders";
import "./globals.css";

const gloock = Gloock({
  subsets: ["latin"],
  weight: ["400"],
  variable: "--font-gloock",
  display: "swap",
});

const crimsonPro = Crimson_Pro({
  subsets: ["latin"],
  weight: ["400", "500"],
  style: ["normal", "italic"],
  variable: "--font-crimson",
  display: "swap",
});

const workSans = Work_Sans({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600"],
  variable: "--font-work-sans",
  display: "swap",
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-ibm-mono",
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(
    process.env.NEXT_PUBLIC_APP_URL ?? "https://halvera.vercel.app"
  ),
  title: "HALVERA — Solana Execution-Delay Alpha-Decay Workbench",
  description:
    "Deterministic execution-delay alpha-decay workbench and slippage-gated Jupiter Swap V2 terminal for Solana long-tail tokens.",
  icons: {
    icon: [{ url: "/brand/halvera-icon-night.svg", type: "image/svg+xml" }],
    apple: "/brand/halvera-icon-night.png",
  },
  openGraph: {
    title: "HALVERA — Solana Execution-Delay Alpha-Decay Workbench",
    description:
      "Deterministic execution-delay alpha-decay workbench and slippage-gated Jupiter Swap V2 terminal for Solana long-tail tokens.",
    images: [
      {
        url: "/brand/halvera-banner-night.png",
        width: 1600,
        height: 900,
        alt: "Halvera — Solana Execution-Delay Alpha-Decay Workbench",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "HALVERA — Solana Execution-Delay Alpha-Decay Workbench",
    description:
      "Deterministic execution-delay alpha-decay workbench and slippage-gated Jupiter Swap V2 terminal for Solana long-tail tokens.",
    images: ["/brand/halvera-banner-night.png"],
  },
};

export const viewport: Viewport = {
  themeColor: "#09090b",
  colorScheme: "dark",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${gloock.variable} ${crimsonPro.variable} ${workSans.variable} ${ibmPlexMono.variable}`}
    >
      <body>
        <SolanaProviders>{children}</SolanaProviders>
      </body>
    </html>
  );
}
