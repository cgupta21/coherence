import type { Metadata, Viewport } from "next";
import { Inter, Sora } from "next/font/google";
import "./globals.css";
import { ThemeProvider } from "@/context/ThemeContext";
import { AuthProvider } from "@/context/AuthContext";
import { PWARegister } from "@/components/common/PWARegister";
import { CookieConsent } from "@/components/common/CookieConsent";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const sora = Sora({
  subsets: ["latin"],
  variable: "--font-sora",
  weight: ["400", "500", "600", "700"],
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
    "Coherence is a modern collaborative workspace that keeps your ideas, notes, and projects in sync — anytime, anywhere. Work together in real-time or offline, without losing a single update.",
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
      "A modern collaborative workspace that keeps your ideas, notes, and projects in sync — anytime, anywhere.",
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
