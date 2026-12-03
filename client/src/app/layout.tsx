import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { ThemeProvider } from "@/context/ThemeContext";
import { AuthProvider } from "@/context/AuthContext";
import { PWARegister } from "@/components/common/PWARegister";
import { CookieConsent } from "@/components/common/CookieConsent";

const inter = localFont({
  src: "../fonts/Inter-variable.woff2",
  weight: "100 900",
  style: "normal",
  variable: "--font-inter",
  display: "swap",
});

const sora = localFont({
  src: "../fonts/Sora-variable.woff2",
  weight: "400 700",
  style: "normal",
  variable: "--font-sora",
  display: "swap",
});

export const metadata: Metadata = {
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.svg", type: "image/svg+xml", sizes: "any" },
      { url: "/favicon-32x32.png", type: "image/png", sizes: "32x32" },
    ],
    apple: { url: "/apple-touch-icon.png", type: "image/png", sizes: "180x180" },
  },
  appleWebApp: { capable: true, title: "Coherence", statusBarStyle: "black-translucent" },
  title: "Coherence — Work Together. Stay in Sync.",
  description:
    "Coherence is an independent collaborative web workspace with account-specific offline drafts and server-authorized synchronization. Availability and storage limits apply.",
  keywords: [
    "Coherence",
    "Real-time collaboration",
    "Offline-first",
    "Workspace",
    "Documents",
    "Notes",
    "Docs",
  ],
  authors: [{ name: "Coherence" }],
  openGraph: {
    title: "Coherence — Work Together. Stay in Sync.",
    description:
      "An independent collaborative web workspace with account-specific local drafts. Synchronization requires a connection, valid session and document access.",
    type: "website",
  },
};

export const viewport: Viewport = {
  themeColor: "#101110",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${sora.variable} min-h-screen bg-[#101110] text-[#F1EBDD]`}
    >
      <body className="min-h-screen bg-[#101110] text-[#F1EBDD] selection:bg-[#B86B3C]/30 antialiased">
        <ThemeProvider>
          <AuthProvider>{children}</AuthProvider>
        </ThemeProvider>
        <PWARegister />
        <CookieConsent />
      </body>
    </html>
  );
}
