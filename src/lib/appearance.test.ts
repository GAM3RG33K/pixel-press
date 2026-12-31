import { afterEach, describe, expect, it } from "vitest";

import { getAppearance, resolveAppearance, setAppearance } from "@/lib/appearance";

afterEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});

describe("appearance", () => {
  it("resolves system against the OS preference", () => {
    expect(resolveAppearance("system", true)).toBe("dark");
    expect(resolveAppearance("system", false)).toBe("light");
    expect(resolveAppearance("light", true)).toBe("light");
    expect(resolveAppearance("dark", false)).toBe("dark");
  });

  it("defaults to system and persists explicit choices", () => {
    expect(getAppearance()).toBe("system");
    setAppearance("light");
    expect(getAppearance()).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    setAppearance("system");
    expect(getAppearance()).toBe("system");
    expect(localStorage.getItem("pp.appearance")).toBeNull();
  });
});
