/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  readonly VITE_EXTENSION_ID?: string;
  readonly VITE_BRIDGE?: "extension" | "mock";
  readonly VITE_LLM_MODE?: "live" | "replay";
  readonly VITE_BASE?: string;
  readonly VITE_APP_VERSION?: string;
  readonly VITE_LOG_LEVEL?: string;
}
