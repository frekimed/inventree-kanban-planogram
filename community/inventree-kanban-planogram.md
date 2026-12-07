---
name: Kanban Planogram
author: frekimed
license: MIT
open_source: true
stable: false
maintained: true
pypi: true
package_name: inventree-kanban-planogram
github: https://github.com/frekimed/inventree-kanban-planogram
issue_tracker: https://github.com/frekimed/inventree-kanban-planogram/issues
website: https://github.com/frekimed/inventree-kanban-planogram
categories:
  - User Interface
  - Barcode
  - Reporting
tags:
  - Kanban
  - Planogram
  - Floorplan
  - Warehouse
  - Wire Rack
  - Healthcare
  - Replenishment
  - Bulk Import
---

Visual **2-Bin Kanban**, **2D Supply Room Floorplan Builder**, and **Metro Wire-Rack Planogram** plugin for InvenTree (`>= 1.0.0`).

### Highlights

- **Interactive 2D Supply Room Floorplan:** Draw custom walls, partitions, and doorways (point-to-point or drag with magnetic corner snapping), drop and rotate wire racks in 90° increments, add new racks inline, and locate items room-wide with a live search list that highlights the matching rack.
- **Scale Wire-Rack Planogram:** True-to-scale elevation editor for Metro Super Erecta wire racks and clear shelf bins with Golden Zone highlighting, shelf focus, drag-and-drop Design Mode, Undo/Redo, optimistic locking, and printable Landscape Letter PDF rack guides.
- **2-Bin Kanban Trigger & Kiosk Barcode Engine:** Product-independent `KANBAN:<location_pk>` barcodes (`BarcodeMixin`), duplicate-scan cooldown guard, and IndexedDB offline scan queueing with automatic FIFO replay.
- **Central Supply Dashboard & Velocity Analytics:** Live pick queue with warehouse pick vs. put-away routing, CSV export, and a **Velocity & Upsizing** tab backed by an immutable `ReplenishmentEvent` audit table (`AppMixin`).
- **Paper-to-Spreadsheet Bulk Import:** Print blank clipboard tally worksheets (PDF) and import `.csv` or Excel `.xlsx` sheets with automatic left-to-right shelf packing and dry-run geometry validation.
