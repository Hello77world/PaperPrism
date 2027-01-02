# PaperPrism Design System — MASTER.md

> Generated via `ui-ux-pro-max` (`--variance 4 --motion 2 --density 7`) and tailored for PaperPrism's Local-First Academic Paper Reading Workbench.

## 1. Visual Direction
- **Style**: Editorial Swiss Minimalism × Scholarly Workbench
- **Pattern**: App Shell (Compact 48px Top Bar + Left Navigation Rail / 3-Pane Resizable Workbench)
- **Design Dials**: Variance `4/10` (Balanced Editorial), Motion `2/10` (Subtle & Reduced-Motion Safe), Density `7/10` (Compact Chrome + Generous Reading Measure)

## 2. Semantic Color Tokens

| Semantic Token | Light (`Warm Archival Paper`) | Dark (`Warm Obsidian Study`) | Role |
| :--- | :--- | :--- | :--- |
| `--surface-canvas` | `#F6F4EF` | `#0E1014` | App canvas, PDF stage, library ground |
| `--surface-panel` | `#FFFFFF` | `#15181F` | TopBar, Sidebar, Main Panels |
| `--surface-elevated` | `#FDFCFA` | `#1C2029` | Cards, Popovers, Modals, Drawers |
| `--surface-subtle` | `#EFECE5` | `#222733` | Segmented tracks, input wells, hover tint |
| `--border-subtle` | `#E6E1D7` | `#262B36` | Hairline structural borders |
| `--border-strong` | `#D1C9BC` | `#363D4D` | Interactive inputs, splitters, hover borders |
| `--text-primary` | `#17191C` | `#ECEFF4` | Headings, core body prose (>13:1 contrast) |
| `--text-secondary` | `#4E5560` | `#A2AAB8` | Summaries, secondary copy (>6.5:1 contrast) |
| `--text-muted` | `#7A828E` | `#737C8C` | Metadata, shortcuts, muted icons |
| `--accent-primary` | `#1D4ED8` | `#60A5FA` | Primary action, active focus, active tabs |
| `--accent-hover` | `#1E40AF` | `#3B82F6` | Hover state for primary accent |
| `--accent-soft` | `#EFF4FF` | `#1D2C49` | Active nav surface, subtle highlight pills |
| `--accent-border` | `#BFDBFE` | `#2A4370` | Accent outlines & linked highlight borders |
| `--accent-ink` | `#1E40AF` | `#93C5FD` | High-contrast text on soft accent |

### Semantic Status & Domain Palette
- **Verified / Analyzed / Survey**: Teal (`#0F766E` light / `#2DD4BF` dark)
- **Modified / Pending / Highlight**: Amber (`#B45309` light / `#FBBF24` dark)
- **Loss / Destructive / Error**: Rose (`#BE123C` light / `#FB7185` dark)

## 3. Typography & Reading Rhythm (Local-First Zero Network Latency)
- **Serif (Paper Titles & Scholarly Accents)**: `"Crimson Pro", "Newsreader", "Source Han Serif SC", "Songti SC", "STZhongsong", Georgia, serif`
- **Sans (UI & Long-form CJK/Latin Body)**: `"Segoe UI Variable Text", "Inter", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif`
- **Mono (Pages, Tokens, Shapes, Formulas)**: `"Cascadia Mono", "Cascadia Code", "JetBrains Mono", Consolas, monospace` + `tabular-nums`
- **Reading Measure**: `.pp-reading-measure` (`max-w-[78ch]`) for full-width reading comfort when PDF pane is collapsed.

## 4. Accessibility & Interaction Rules
- Visible `focus-visible` ring on all interactive controls (`--accent-primary`).
- Never convey status by color alone (pair status dots/colors with icons or text labels).
- Respect `@media (prefers-reduced-motion: reduce)` globally.
- Preserve GPU compositing & zero-jank splitter/React Flow drag optimizations (`contain: layout style`, `pp-pane-resizing`, `rf-interacting`).
- Use `lucide-react` consistently across all views with clean `aria-hidden="true"` on decorative icons and `aria-label` on icon-only controls.
