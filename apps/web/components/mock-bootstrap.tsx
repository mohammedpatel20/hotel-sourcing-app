"use client";
import { useCallback, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { IS_MOCK } from "@/lib/ui/mock-mode";

const MockStarter = dynamic(() => import("./mock-starter"), { ssr: false });

/** In mock mode starts the MSW browser worker before rendering children. */
export function MockBootstrap({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(!IS_MOCK);
  const onReady = useCallback(() => setReady(true), []);
  if (!ready) return (
    <>
      <MockStarter onReady={onReady} />
      <div className="p-6 text-xs text-slate-500">Starting mock API...</div>
    </>
  );
  return <>{children}</>;
}
