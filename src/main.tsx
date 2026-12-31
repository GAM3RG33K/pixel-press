import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { initAppearance } from "@/lib/appearance";
import "@fontsource-variable/schibsted-grotesk";
import "@fontsource-variable/jetbrains-mono";
import "./index.css";

// Browser development only: install a canned native-bridge so the UI can be
// developed/tested without the app binaries. Never in production bundles.
async function bootstrap() {
  if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
    const { installDevBridge } = await import("@/lib/dev-bridge");
    installDevBridge();
  }
  initAppearance();
  const container = document.getElementById("root");
  if (!container) {
    throw new Error("Root element #root not found");
  }
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void bootstrap();
