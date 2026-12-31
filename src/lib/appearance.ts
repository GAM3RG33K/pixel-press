/** Window appearance: follow macOS, or force light/dark. Stored locally; never leaves the device. */
export type Appearance = "system" | "light" | "dark";

const STORAGE_KEY = "pp.appearance";
const listeners = new Set<(value: Appearance) => void>();
let media: MediaQueryList | null = null;

export function getAppearance(): Appearance {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw === "light" || raw === "dark" ? raw : "system";
  } catch {
    return "system";
  }
}

export function resolveAppearance(value: Appearance, prefersDark: boolean): "light" | "dark" {
  if (value === "system") return prefersDark ? "dark" : "light";
  return value;
}

function prefersDark(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)").matches
    : true;
}

function paint(value: Appearance): void {
  const resolved = resolveAppearance(value, prefersDark());
  const root = document.documentElement;
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
}

/** Apply the stored appearance and keep it in sync with the system setting. */
export function initAppearance(): void {
  const value = getAppearance();
  paint(value);
  if (typeof window.matchMedia === "function" && !media) {
    media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", () => paint(getAppearance()));
  }
  void syncNativeTheme(value);
}

export function setAppearance(value: Appearance): void {
  try {
    if (value === "system") localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Storage unavailable — still apply for this session.
  }
  paint(value);
  void syncNativeTheme(value);
  listeners.forEach((listener) => listener(value));
}

export function subscribeAppearance(listener: (value: Appearance) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Match the native window chrome (titlebar, traffic lights) to the chosen appearance. */
async function syncNativeTheme(value: Appearance): Promise<void> {
  if (!("__TAURI_INTERNALS__" in window)) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setTheme(value === "system" ? null : value);
  } catch {
    // Older shells without the permission keep the system chrome.
  }
}
