import type { Metadata, Viewport } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans_Condensed } from "next/font/google";
import { AppHeader, DevnetBanner } from "@/components/app-header";
import { ChainStatusNotice } from "@/components/chain-status-notice";
import { Providers } from "@/components/providers";
import "./globals.css";

const mono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-plex-mono" });
const condensed = IBM_Plex_Sans_Condensed({ subsets: ["latin"], weight: ["400", "500", "600"], variable: "--font-plex-condensed" });

export const metadata: Metadata = {
  title: "PriceLand · own the price of Bitcoin",
  description: "Own BTC price bands per hour as land and earn rent while the price sits in your band. Solana devnet demo.",
};

export const viewport: Viewport = {
  themeColor: "#121519",
  colorScheme: "dark",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${mono.variable} ${condensed.variable}`}>
      <body>
        <Providers>
          <DevnetBanner />
          <AppHeader />
          <main className="mx-auto w-full max-w-[1680px] px-4 py-4">
            <ChainStatusNotice />
            {children}
          </main>
        </Providers>
      </body>
    </html>
  );
}
