import { vi } from "vitest";
/** Silence the structured logger in tests (it writes to console.*). */
export function quiet() {
  for (const m of ["debug", "info", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => {});
}
