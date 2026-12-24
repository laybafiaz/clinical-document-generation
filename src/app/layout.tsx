import type { Metadata } from "next";
import localFont from "next/font/local";
import { AuthGate } from "@/components/AuthGate";
import "./globals.css";

// The font files ship in src/app/fonts, so neither the build nor the browser reaches Google Fonts.
const inter = localFont({
  src: "./fonts/InterVariable.woff2",
  weight: "100 900",
  variable: "--font-sans",
});

// Ids, JSON and raw markdown in the document workspace.
const mono = localFont({
  src: [
    { path: "./fonts/JetBrainsMono-Regular.woff2", weight: "400", style: "normal" },
    { path: "./fonts/JetBrainsMono-Medium.woff2", weight: "500", style: "normal" },
  ],
  variable: "--font-mono",
});

export const metadata: Metadata = {
  title: { default: "DocGen - Home", template: "DocGen - %s" },
  description: "Governed medical content, from skill to document.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable} h-full antialiased`}>
      <body className={`${inter.className} min-h-full bg-canvas text-ink`}>
        <AuthGate>{children}</AuthGate>
      </body>
    </html>
  );
}
