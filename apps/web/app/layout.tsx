import type { ReactNode } from "react";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";
import { MockBootstrap } from "@/components/mock-bootstrap";

export const metadata = { title: "Hotel Video QC" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <MockBootstrap>{children}</MockBootstrap>
        <Toaster />
      </body>
    </html>
  );
}
