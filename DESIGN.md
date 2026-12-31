---
name: pixel-press
description: Local-first video compression desktop app — "Studio": media first, one inspector, native chrome.
colors:
  primary: oklch(0.76 0.135 298)
  background: oklch(0.185 0.005 285)
  titlebar: oklch(0.215 0.006 285)
  stage: oklch(0.165 0.005 285)
  inspector: oklch(0.225 0.006 285)
  card: oklch(0.225 0.006 285)
  popover: oklch(0.24 0.006 285)
  secondary: oklch(0.29 0.007 285)
  muted: oklch(0.27 0.006 285)
  accent: oklch(0.3 0.008 285)
  foreground: oklch(0.96 0.003 285)
  muted-foreground: oklch(0.72 0.01 285)
  border: oklch(0.31 0.006 285)
  input: oklch(0.33 0.006 285)
  ring: oklch(0.76 0.135 298)
  success: oklch(0.76 0.14 160)
  warning: oklch(0.82 0.14 85)
  info: oklch(0.75 0.11 240)
  destructive: oklch(0.66 0.19 25)
  primary-foreground: oklch(0.2 0.03 298)
typography:
  display:
    fontFamily: "Schibsted Grotesk", ui-sans-serif, system-ui, sans-serif
    fontSize: "2rem"
    fontWeight: 650
    lineHeight: 1.15
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Schibsted Grotesk", ui-sans-serif, system-ui, sans-serif
    fontSize: "1.125rem"
    fontWeight: 600
    lineHeight: 1.4
  body:
    fontFamily: "Schibsted Grotesk", ui-sans-serif, system-ui, sans-serif
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "Schibsted Grotesk", ui-sans-serif, system-ui, sans-serif
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "0.08em"
  mono:
    fontFamily: "JetBrains Mono", ui-monospace, "SFMono-Regular", "Menlo", monospace
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.5
rounded:
  sm: "8px"
  md: "10px"
  lg: "12px"
  xl: "16px"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.md}"
    padding: "10px 20px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    padding: "10px 16px"
  button-outline:
    backgroundColor: "transparent"
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    padding: "10px 16px"
  card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.lg}"
    padding: "16px"
  dropzone:
    backgroundColor: "{colors.card}"
    textColor: "{colors.muted-foreground}"
    rounded: "{rounded.xl}"
    padding: "32px"
  input:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.md}"
    padding: "8px 12px"
  chip:
    backgroundColor: "{colors.secondary}"
    textColor: "{colors.muted-foreground}"
    rounded: "{rounded.full}"
    padding: "6px 12px"
---

# pixel-press — DESIGN.md

<!-- impeccable:design-schema 1 -->

## Overview

"Studio" — a media-first Mac workspace. The video fills the stage on the left; one inspector on the right holds every decision, top to bottom: quality, estimated size, format/size/audio/save location, advanced settings, then the primary action pinned at the bottom. Graphite neutrals with one lavender accent. Native window chrome: a unified overlay titlebar on macOS with traffic lights inset, the app name centred, and utility icons (tasks, diagnostics, shortcuts, settings) on the right. Everything local; nothing uploads.

Shipped typeface is **Schibsted Grotesk** (variable, self-hosted via `@fontsource-variable/schibsted-grotesk`); JetBrains Mono (variable, self-hosted) for mono. Never via CDN.

## Colors

Light and dark appearances. Default follows macOS; Settings → Appearance can force Light or Dark (stored locally as `pp.appearance`). Dark tokens live on `:root`, light overrides on `:root[data-theme="light"]`; an inline script in `index.html` sets `data-theme` before first paint, and the native window theme is synced so the titlebar and traffic lights match. All values are OKLCH, defined once in `src/index.css` (`@theme inline` for Tailwind v4).

- **Light palette** — near-white `background` (`oklch(0.975 0.002 285)`), white `inspector`/cards, light-grey `titlebar`/`stage`, deeper violet `primary` (`oklch(0.55 0.2 295)`) with white text, darker semantic colours so text keeps 4.5:1 on white. The video stage stays black in both appearances.
- **segment** — selected segment of a segmented control: raised grey in dark, white with a hairline shadow in light.

- **Primary (`--primary`, oklch(0.76 0.135 298))** — lavender. The single primary button per view (Compress copy, Show in Finder), focus rings, progress fill, the active drop state.
- **Window surfaces** — `titlebar` (chrome strip), `stage` (darkest; behind media so the video reads first), `inspector` (one step lighter; settings pane), `background` (home and secondary flows).
- **Controls** — `secondary` for segmented-control tracks and secondary buttons, `accent` for the selected segment and hovers. `press-paper` remains as the raised-card tone for drawers, popovers and legacy cards.
- **Foreground/muted** — `foreground` near-white; `muted-foreground` for labels and captions (meets 4.5:1 on `inspector`).
- **Semantic** — `success`, `warning`, `info`, `destructive` used sparingly, always with text, never colour-only.

No second accent, no gradients behind content, no glow shadows.

## Typography

Shipped (v0.2.0 revamp):

- **Display/Title/Body/Label — Schibsted Grotesk** (`ui-sans-serif` fallback): display 650 weight tight tracking; body 400 at 0.9375rem/1.6; labels 0.75rem semibold, 0.08em tracking, caps for section labels.
- **Mono — JetBrains Mono**: filenames, ffprobe output, CRF/codec tables, diagnostic logs, paths. Never body copy.
- Scale ratio ≈ 1.2; no sizes outside the recorded token set.

Display/hero tokens added for the revamp: `--text-display` (3.25rem, -0.035em) and `--text-hero` (4.5rem, -0.04em) for the outcome numeral. `--press-paper` / `--press-paper-edge` card tone and `.press-field` halftone utility added. Inter removed entirely.

## Layout

- **Window**: full-height app (`h-dvh`), no page scroll. Titlebar 44px, drag region; on macOS a 72px left inset clears the traffic lights.
- **Home**: one full-window dashed drop target. Headline, one-line reassurance, `Choose videos…` (primary) and `Choose folder…` (secondary). Supported formats sit at the bottom.
- **Studio (single file)**: two columns — stage `minmax(0,1fr)` and inspector 340px (380px at `xl`). Stage: back chevron, filename, `W × H · fps · duration`, then the preview filling the rest. Inspector scrolls; its action footer does not.
- **Default output**: one universal MP4 (H.264) copy. The Format row offers MP4 · H.264, WebM · VP9, MP4 + WebM, and MP4 · H.265 when the encoder has it.
- **Inspector order**: title → quality segmented control (Smaller · Balanced · Sharper) → estimated size range + original size → setting rows (Format, Size, Audio, Save to) → Advanced settings disclosure (goal, plan review, presets, encoder list) → pinned primary action. During encode the footer becomes progress + ETA + Cancel. After encode the inspector becomes the result: savings headline, each copy with Show in Finder, "Your original is unchanged", a More disclosure (markup, three-level trial, technical details), then Show in Finder / Adjust settings / Another video.
- **Folder**: header with back chevron, folder icon, folder name and `N videos · size`; quality segmented control on the right. Video details are read automatically on load. Full-width table: checkbox · file name · format (`MOV · 1080p`) · original · estimate range · status (Ready / progress + ETA / `NN% smaller` / Failed / Skip), with a per-row settings icon on hover and Show in Finder once done. Advanced settings (goal, folder plan) sit under the table. Footer: selection count + estimated savings and the destination folder on the left; `Compress N videos` on the right. While running it shows `Compressing i of n`, ETA and Stop; when finished, total saved and Show in Finder.
- **Preview**: native `<video>` controls. After encode an Original | Compressed switch overlays the top-left and keeps the playhead. Formats the webview can't decode show a quiet placeholder; compression is unaffected.
- **Titlebar utilities**: tasks button (spinner while running, check + count when done) opens a popover below it; diagnostics log and shortcuts likewise. Nothing floats over content.
- **Grid**: 4px spacing scale; 24px pane padding.
- **Settings drawer** (right side, `z-50`, 420px max): sidebar with Engine | Cache | Updates | Backup sections. Engine = diagnostics + Local AI card; Cache = live `$APPDATA/cache` usage, per-part breakdown, "Clear cache" with `window.confirm`; Updates = current version + flavor, check button, release notes + per-asset download (opens to `~/Downloads`); Backup = export/import the whole app config as one versioned JSON (`pixel-press-config.json`, `schemaVersion: 1` — presets + AI/engine prefs + advanced-mode flag; no model weights/logs/paths; import collision-renames presets, previews the diff before applying).
- **Marquee**: overflow-aware filename wrapper — duplicates content and cycles `translateX` only when it overflows; pauses on `:hover`/`:focus-within`; `prefers-reduced-motion` falls back to ellipsis; siblings never shrink (`min-w-0`).
- Settings/utility screens follow the same card layout: one card per concern, label above control.

## Elevation & Depth

Flat + tonal layering, not shadows:

- Layering via `card` on `background` (one step of tonal elevation); `border` (`oklch(0.32 0.02 275)`) delineates cards and dividers.
- **No glassmorphism**, no backdrop-filter blur as decoration (header + tasks-tray use `backdrop-blur` as incumbents — keep it minimal there and nowhere else).
- No gradient text; no neon glows; no inner glows. Progress bars flatten to `primary` at 100%.
- When depth is needed, step the tone (background → card → muted → secondary), never shadow opacity.

## Shapes

- Radius: `sm 8px` (inputs, chips' inner), `md 10px` (buttons, inputs default), `lg 12px` (cards), `xl 16px` (drop zone, hero), `full` (chips/badges).
- Form language: softly rounded rectangles; no sharp 90° corners anywhere; no circular buttons.
- Borders: 1px `border`; dashed only for the drop zone.
- Icons: lucide, `size-4`/`5`, `aria-hidden`; never multicolor.

## Components

- **button-primary** — solid `primary`, `primary-foreground` text, `md` radius; hover lifts lightness slightly (`color-mix` toward white 6%); disabled at 40% opacity; loading state shows spinner inline.
- **button-outline** — transparent with `border`; hover raises `muted`; used for secondary actions (Copy, Download all).
- **tasks-tray** — titlebar button + popover anchored below it; hidden when there are no tasks; `aria-live="polite"` count; rows with `max-h-64` scroll.
- **segmented** — `secondary` track, selected segment `accent` with a hairline highlight; `role="radiogroup"`; 32px tall.
- **setting-row** — label left (`muted-foreground`), compact native `<select>` right with an up/down chevron; read-only rows show plain text.
- **disclosure** — native `<details>` with a rotating chevron; used for Advanced settings and More.
- **marquee** — overflow-aware inline animation for filenames; `prefers-reduced-motion` → static ellipsis; sibling text always reserves width.
- **button-ghost** — borderless text/icon button; danger variant for Clear/Remove.
- **card** — `card` surface, 1px `border`, `lg` radius, 16px padding; the universal container.
- **dropzone** — dashed `border`, `xl` radius, centered content; `dragging` state tints `primary/10`; `busy` swaps icon for spinner and shows "Reading file…"; errors render inline with destructive styling.
- **chip** — `secondary` background, `muted-foreground` text, `full` radius; preset labels and capability badges. User presets get an emerald ★ variant (vs violet built-in presets).
- **plan-review** — read-only parameter table directly under the intent bar (default); Advanced user mode toggle in its header unlocks constrained editing (dropdowns/slider/toggles — every value allowlisted to ffmpeg args). Rows carry provenance badges: ● you / ● AI / ● rule / ● preset / ● default. CRF row explains semantics inline. Footer saves the current recipe as a named preset.
- **model-required-modal** — blocking dialog when an intent exceeds rule-engine coverage and no local model is ready: "Download model & encode" (~270 MB, auto-starts encode when ready) · "Skip download — best-effort with rule engine" · cancel.

- **progressbar** — 8px track (`secondary`), `primary` fill with 300ms width transitions; per-variant and overall variants; percent in mono.
- **input** — `background` fill (not card), `border` stroke, `md` radius; focus ring `ring` at 2px; mono for CRF/paths inputs.
- **Engine badges / local-AI status card** — `info`/`success`/`warning` tints at low alpha backgrounds with solid borders; never text-in-color alone.

## Do's and Don'ts

**Do**

- Keep one accent (`primary`) in every view; let semantic colors wait their turn.
- Mono for anything machine-made: filenames, CRF, ffmpeg output, paths.
- Respect `prefers-reduced-motion` (already in `index.css`) and never animate layout properties.
- One primary button per view: `Compress copy` before encode, `Show in Finder` after.
- 4.5:1 contrast minimum; test against `card`, not `background`.
- Self-host every font (`@fontsource-variable/*`); zero CDN fonts.

**Don't**

- No glassmorphism, no backdrop-filter decoration, no gradient text, no glow shadows, no neon.
- No second brand accent; no rainbow charts (Compare table stays mono + one success green for savings).
- Don't let the primary action scroll away — it stays pinned at the bottom of the inspector.
- Don't float buttons or pills over content; window utilities live in the titlebar.
- Don't add loading spinners without an accessible label (`aria-busy`, `role="status"` on progress).
- Don't claim cloud features, accounts, uploads, or "AI-powered compression" in copy — the product is local-only; AI is optional, local, and off by default.
- Don't use other people's icons sets mixed with lucide.
