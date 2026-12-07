import type { Metadata } from "next";
import { JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";

const body = Plus_Jakarta_Sans({ variable: "--nf-body", subsets: ["latin"] });
const data = JetBrains_Mono({ variable: "--nf-data", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Sapa · Multilingual customer agent + eval harness",
  description:
    "A multilingual flight-disruption agent with a deterministic policy engine, tool-layer guardrails, an inspectable trace and a versioned eval suite.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${body.variable} ${data.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}
