# Changelog

All notable changes to `inventree-kanban-planogram` are documented in this file.

## [0.1.0] - 2026-11-28

Initial beta release for InvenTree `>= 1.0.0` (verified on InvenTree `1.7.4`).

### Added
- **2D Supply Room Floorplan & Wall Builder:**
  - Interactive Konva 2D supply room canvas with point-to-point & click-drag wall, partition, and doorway drawing, magnetic corner snapping, wall splitting, and 1-click Rectangle / L-Shape / Alcove presets.
  - Drag-and-drop Metro wire rack placement with 90° rotation, server-side 2D AABB collision validation, and `+ Add Rack` slide-out drawer.
  - **Live Room Item Finder** panel that searches across all racks in a room and highlights the matching rack on selection with direct drill-through.
- **Metro Wire-Rack Elevation Planogram:**
  - True-to-scale Konva wire-rack elevation for standard Metro Super Erecta racks (`48"×18"`, `48"×24"`, `60"×24"`, `36"×18"`) and clear 12" shelf bins (`Uline` & `Quantum`).
  - Design/Edit Mode with grid snapping, shelf-to-shelf dragging, collision snap-back, 25-state Undo/Redo, optimistic locking (`409 Conflict`), and Landscape Letter PDF rack guide export.
  - Clean 3-stage navigation (`Supply Rooms → 2D Room Floorplan → Rack Planogram` with `← Back to Room Layout`).
- **2-Bin Kanban Trigger Engine & Offline Kiosk Scanning:**
  - Slot-based `KANBAN:<location_pk>` `BarcodeMixin` protocol and REST state machine (`STOCKED`, `TRIGGERED`, `PICKING`, `STOCKOUT_ALERT`) with duplicate-scan cooldown protection.
  - IndexedDB offline scan queue with automatic FIFO timestamp replay on reconnect.
- **Central Supply Dashboard & Velocity Analytics (`AppMixin`):**
  - Immutable `ReplenishmentEvent` audit log and `BinTemplate` Django models + initial migrations (`0001_initial`).
  - `GET /plugin/kanban-planogram/api/analytics/velocity/` endpoint and **Velocity & Upsizing** dashboard tab flagging frequent STAT stockout bins and high-velocity upsizing candidates.
- **Bulk Onboarding (CSV / Excel `.xlsx`) & Printable Paper Tally Worksheet:**
  - Printable blank 2-page Landscape Letter paper inventory worksheet PDF.
  - Zero-dependency `.csv` and `.xlsx` parser + clipboard paste import with left-to-right shelf auto-packing, geometry validation dry-run preview, and atomic commit.
