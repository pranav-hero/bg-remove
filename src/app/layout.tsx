import type { Metadata } from "next";
import { Toaster } from "@/components/ui/sonner";
import "./globals.css";

export const metadata: Metadata = {
  title: "BG Remover",
  description: "Offline video background removal with transparent export.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark h-full antialiased">
      <body className="bg-background text-foreground h-full overflow-hidden">
        {children}
        <Toaster position="bottom-right" theme="dark" />
      </body>
    </html>
  );
}
