/**
 * Shared Local AI (SmolLM2-360M) availability status.
 *
 * The intent bar and the model-required modal both need to know whether the
 * on-device model is downloaded and ready. Re-checks on mount and whenever the
 * user changes preferences (which is how Settings → Local AI signals a download).
 */

import { useCallback, useEffect, useState } from "react";

import { isTauri, checkLlm } from "@/lib/tauri";

export type LlmStatus = "checking" | "ready" | "absent";

export function useLlmStatus(): {
  status: LlmStatus;
  aiReady: boolean;
  refresh: () => void;
} {
  const [status, setStatus] = useState<LlmStatus>("checking");

  const refresh = useCallback(() => {
    if (!isTauri()) {
      setStatus("absent");
      return;
    }
    setStatus("checking");
    checkLlm("smollm2-360m")
      .then((result) => setStatus(result.ready ? "ready" : "absent"))
      .catch(() => setStatus("absent"));
  }, []);

  useEffect(() => {
    refresh();
    const onStorage = () => refresh();
    window.addEventListener("storage", onStorage);
    window.addEventListener("pixel-press:preferences-changed", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pixel-press:preferences-changed", onStorage);
    };
  }, [refresh]);

  return { status, aiReady: status === "ready", refresh };
}
