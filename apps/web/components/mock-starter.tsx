"use client";
import { useEffect } from "react";
import { startMocks } from "@/mocks/browser";

/** Loaded client-only (ssr: false) because msw/browser is not resolvable in the server bundle. */
export default function MockStarter({ onReady }: { onReady: () => void }) {
  useEffect(() => {
    void startMocks().then(onReady);
  }, [onReady]);
  return null;
}
