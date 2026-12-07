# inventree-kanban-planogram

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![InvenTree](https://img.shields.io/badge/InvenTree-%3E%3D1.0.0-blue.svg)](https://inventree.org)
[![Python](https://img.shields.io/badge/Python-%3E%3D3.9-blue.svg)](https://www.python.org)

Visual **2-Bin Kanban**, **2D Supply Room Floorplan Builder**, and **Metro Wire-Rack Planogram** plugin for [InvenTree](https://inventree.org) (`>= 1.0.0`, verified on `1.7.4`).

Built as a standalone, zero-fork plugin using official InvenTree `AppMixin`, `UserInterfaceMixin`, `SettingsMixin`, `UrlsMixin`, and `BarcodeMixin` APIs, with a strict **Zero-PHI** boundary (tracks only physical supply SKUs, rack/bin geometry, lot/expiration data, and unit-level replenishment events).

---

## Key Features

- **Supply Room Selector & Interactive 2D Floorplan Builder**
  - Browse supply rooms and open each room's interactive 2D architectural floorplan by default.
  - Draw custom room walls, interior partitions, and doorways (point-to-point polyline chaining or click-and-drag, magnetic corner snapping, wall splitting, and 1-click **Rectangle**, **L-Shape**, and **Alcove** presets).
  - Add new Metro wire racks directly from the room view (`+ Add Rack` slide-out drawer), drag and rotate racks in 90° increments with server-side 2D collision validation, and click any rack to drill into its shelf elevation.
  - **Live Room Item Finder:** Search across all racks in a room by part name, IPN/SKU, MMIS #, or clinical synonym—select any match from the live list to highlight its rack on the floorplan and jump straight to that shelf and bin.
- **Scale Wire-Rack Elevation Planogram**
  - Interactive HTML5 canvas (Konva) rendering Metro Super Erecta wire racks (`48"×18"`, `48"×24"`, `60"×24"`, `36"×18"`) and clear 12" shelf bins (`Uline` & `Quantum`) to exact millimeter scale (toggleable between `in` and `mm`).
  - Ergonomic **Golden Zone** overlay, shelf focus filter, instant synonym search highlighting, drag-and-drop **Design / Edit Mode** with Undo/Redo (`Ctrl+Z` / `Ctrl+Y`), optimistic concurrency locking (`409 Conflict`), and laminated **Landscape Letter PDF** rack guide export.
- **2-Bin Kanban Trigger Engine & Kiosk Barcode Scanner**
  - Product-independent slot barcodes (`KANBAN:<location_pk>`) supporting `STOCKED → TRIGGERED → PICKING → STOCKED` and `STOCKOUT_ALERT` escalation with configurable duplicate-scan cooldown protection.
  - **Offline-Resilient Kiosk Mode:** Scans captured during brief Wi-Fi dropouts queue in IndexedDB with original timestamps and automatically replay in FIFO order upon reconnect.
- **Central Supply Dashboard Widget & Velocity Analytics**
  - Live **Active Pick Queue** with KPI cards, STAT stockout banner, Nursing Unit filter, **Warehouse Pick Order** vs. **Put-Away Order** sorting, inline **Start Pick** / **Mark Restocked** actions (`>= 44px` touch targets), and CSV/JSON export.
  - **Velocity & Upsizing Alerts** tab backed by an immutable `ReplenishmentEvent` audit table (`GET /plugin/kanban-planogram/api/analytics/velocity/`) that flags bins with repeated STAT stockouts or high weekly turnover and recommends right-sized `bin_qty` values.
- **Paper-to-Spreadsheet Bulk Inventory Onboarding**
  - Print **blank Landscape Letter paper tally worksheets (PDF)** for staff walking supply rooms on clipboards.
  - Download a ready-to-fill CSV/Excel template, upload **`.csv` or `.xlsx`** files (or paste directly from Excel/Google Sheets), review a **Dry-Run Preview** with automatic left-to-right shelf packing and collision checks, and commit atomically.

---

## Installation

### Via InvenTree Admin Center (Recommended)

1. Open **Admin Center → Plugins**.
2. Click **Install Plugin** and enter `inventree-kanban-planogram`.
3. Enable the plugin and configure integration toggles (see below).

### Via `pip` / Docker `plugins.txt`

Add to your InvenTree `plugins.txt` (or install into your InvenTree Python virtual environment):

```bash
pip install inventree-kanban-planogram
```

---

## Configuration

1. In InvenTree **Admin Center → Plugins → Plugin Settings**, enable:
   - **Enable interface integration** (`ENABLE_PLUGINS_INTERFACE`)
   - **Enable URL integration** (`ENABLE_PLUGINS_URL`)
   - **Enable app integration** (`ENABLE_PLUGINS_APP`) — required for the `ReplenishmentEvent` audit table and `BinTemplate` database model.
2. Enable **Kanban Planogram** in the plugin list.
3. Run database migrations and collect static files (in Docker, pass `-T` to avoid a Python 3.14 `pyinvoke` TTY bug):
   ```bash
   invoke migrate
   invoke static
   ```
   Then restart the InvenTree server and worker processes.

### Plugin Settings

| Setting | Default | Description |
| :--- | :--- | :--- |
| `DISPLAY_UNIT` | `in` | Display unit (`in` or `mm`); internal storage is always integer millimeters. |
| `SNAP_GRID_MM` | `10` | Horizontal drag-and-drop snap increment on rack shelves (mm). |
| `DUPLICATE_SCAN_COOLDOWN_SEC` | `300` | Cooldown window during which repeat barcode triggers are treated as idempotent no-ops. |
| `ENABLE_AUTO_STOCK_TRANSFER` | `False` | Automatically transfer `bin_qty` from Central Supply on restock confirmation. |
| `CENTRAL_SUPPLY_LOCATION` | *(unset)* | Source `StockLocation` used when automatic stock transfer is enabled. |
| `BIN_CATALOG_JSON` | Clear 12" bin catalog | JSON catalog of standard Kanban shelf bin templates (also extendable via Django Admin `BinTemplate`). |

---

## Permissions Model

| Role | Required InvenTree Permissions | Capabilities |
| :--- | :--- | :--- |
| **Clinical Staff** | `stock.view_stocklocation` | View rooms/racks, search items, trigger empty bin replenishment, scan kiosk barcodes, print worksheets/guides. |
| **Central Supply Tech** | `stock.change_stockitem` | Start picks, confirm restocks (lot/expiry), export pick lists, view velocity/upsizing alerts. |
| **Materials Admin** | `stock.change_stocklocation` | Draw/edit 2D room walls & floorplans, add racks & bins, edit shelf layouts, run bulk CSV/Excel imports. |

---

## Optional Sample Pilot Data

To explore with a pre-built Emergency Department Trauma room (`MAIN → ED → TRAUMA-1`, 2 Metro racks, 18 clear Kanban bins, and 30-day sample velocity events):

```bash
python manage.py shell -c "from kanban_planogram.fixtures.seed_ed_pilot import seed_ed_pilot_data; print(seed_ed_pilot_data())"
```

---

## Development & Building from Source

```bash
# 1. Build frontend bundles into kanban_planogram/static/
cd frontend
npm ci
npx tsc --noEmit
npm test
npm run lint
npm run build
cd ..

# 2. Run backend tests & linter
pytest kanban_planogram/tests/
ruff check kanban_planogram/

# 3. Build distributable wheel & source archive
python -m build
```

---

## License

MIT License — see [LICENSE](LICENSE).
