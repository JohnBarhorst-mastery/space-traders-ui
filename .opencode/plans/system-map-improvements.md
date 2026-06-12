# System Map Improvements

**Status: COMPLETE**

## Changes made

### app/systems/[systemSymbol]/page.tsx
- Widened page container from `max-w-5xl` to `max-w-7xl`.

### components/systems/SystemView.tsx
- Removed inline waypoint list section.
- Dropped `Link` and `WaypointItem` imports (now owned by `SystemMapClient`).
- Layout now renders only header + `SystemMapClient`.

### components/systems/SystemMapClient.tsx
- Now owns the full two-column layout (`h-[calc(100vh-180px)]`).
- Left 1/3: `<aside>` with `overflow-y-auto` scrollable waypoint list using `WaypointItem`.
- Right 2/3: `SystemMap` filling available height.
- Passes `isHighlighted={highlighted === wp.symbol}` to each `WaypointItem`.

### components/systems/WaypointItem.tsx
- Added optional `isHighlighted?: boolean` prop.
- When highlighted, applies `bg-zinc-800/60` background for visual feedback when hovered from the map.

### components/systems/SystemMap.tsx
- **Zoom/pan via SVG viewBox state** (`{ x, y, w, h }`).
- Scroll-wheel zoom to cursor (non-passive listener via `useEffect`).
- Mouse-drag pan with `cursor-grab` / `cursor-grabbing` feedback.
- `+` / `−` zoom buttons + `Reset` button in map header (Reset only shown when zoomed).
- Live zoom multiplier display (e.g. "2.5×") when zoomed.
- Map fills full container height (`h-full`) instead of old `max-h-72`.
- **Zoom-threshold labels at ≥1.5×**: waypoint short suffix (e.g. "C3"), 🏪 for MARKETPLACE, ⚓ for SHIPYARD.
- Existing 🚀 (ships) and 📜 (contracts) remain always-visible.
- Tooltip position calculation updated for dynamic viewBox offset.
- `stopPropagation` on waypoint dot `mousedown` prevents accidental pan on hover/click.
