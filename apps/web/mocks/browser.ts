import { setupWorker } from "msw/browser";
import { handlers } from "./handlers";

let started: Promise<unknown> | null = null;

export function startMocks() {
  started ??= setupWorker(...handlers).start({ quiet: true });
  return started;
}
