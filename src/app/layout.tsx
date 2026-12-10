import type { Metadata } from "next";
import { JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const body = Plus_Jakarta_Sans({ variable: "--nf-body", subsets: ["latin"] });
const data = JetBrains_Mono({ variable: "--nf-data", subsets: ["latin"] });

const TITLE = "Sapa · Multilingual customer agent + eval harness";
const DESCRIPTION =
  "A multilingual flight-disruption agent with a deterministic policy engine, tool-layer guardrails, an inspectable trace and a versioned eval suite.";

/** Absolute origin for social images: NEXT_PUBLIC_SITE_URL, else Vercel's production domain, else local dev. */
const siteUrl =
  process.env.NEXT_PUBLIC_SITE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000");

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, type: "website", siteName: "Sapa" },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${body.variable} ${data.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
