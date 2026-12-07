# InvenTree Hospital 2-Bin Kanban & Wire-Rack Planogram Plugin

**Target Repository:** `inventree-kanban-planogram`  
**Target Platform:** InvenTree `>= 1.0.0` (tested against `1.7.x`)  
**Primary Pilot Scope:** Hospital Emergency Department (ED) supply rooms  
**Long-Term Scope:** Hospital-wide multi-unit 2-bin Kanban replenishment and wire-rack visualization  
**License:** MIT  

---

## 1. Agent Directives & Architectural Guardrails

Read and follow these rules before generating or modifying any code:

1. **Do NOT fork InvenTree core.** All functionality must live inside a standalone, pip-installable InvenTree plugin package (`inventree-kanban-planogram`) using official `plugin.mixins` APIs.
2. **Use the official plugin scaffold.** Initialize the project via `inventree-plugin-creator` (`create-inventree-plugin`) so Vite externalization (`react`, `react-dom`, `@mantine/core`), Biome formatting, and InvenTree entrypoints match core expectations.
3. **Zero-PHI Boundary (Strict Security Rule).** Never add fields, models, logs, or UI elements for Patient Health Information (PHI), patient MRNs, encounter numbers, or clinical billing. This system tracks only supply SKUs, physical rack/bin geometry, lot/expiration data, and unit-level replenishment events.
4. **Single Source of Truth.** InvenTree's `StockLocation` hierarchy and REST API are the authoritative data store. The React/Konva canvas is strictly a visual projection of server state. All layout mutations must pass server-side collision validation and optimistic concurrency checks (`layout_version`).
5. **Trigger-Based 2-Bin Kanban (Not Manual Counting).** Clinicians never manually decrement item counts. Scanning an empty Bin A triggers a fixed-quantity replenishment request (`bin_qty`) while clinicians pull from Bin B.
6. **Verify Every Milestone.** Execute backend `pytest` suites, TypeScript typechecks (`tsc --noEmit`), and Vite production builds (`npm run build`) at the end of every phase before advancing.

---

## 2. System Architecture & Tech Stack

### 2.1 Core Stack

| Layer | Technology | Notes |
| :--- | :--- | :--- |
| **Host Application** | InvenTree `1.7.x` (Docker dev stack) | PostgreSQL + Redis + Django/DRF |
| **Plugin Backend** | Python `3.11+`, Django REST Framework | Uses `InvenTreePlugin` mixins |
| **Plugin Frontend** | React `18+`, TypeScript, Mantine UI, Axios | Must share InvenTree's runtime React/Mantine globals |
| **2D Planogram Canvas** | `konva`, `react-konva` | Scaled elevation rendering, drag-and-drop, snapping |
| **Export / Print** | `jspdf` + Konva stage SVG/PNG export | Generates laminated 1:1 wire-rack guides |
| **Build & Lint** | Vite, Biome (`biome.json`), Ruff/Pytest | Output bundles compiled into `kanban_planogram/static/` |

### 2.2 Required InvenTree Plugin Mixins

Register the main plugin class `KanbanPlanogramPlugin` in `kanban_planogram/core.py` inheriting from:

- `UserInterfaceMixin`: Injects the **Rack Planogram** panel on `StockLocation` detail pages (`get_ui_panels`), the **Central Supply Replenishment** widget on the dashboard (`get_ui_dashboard_items`), and a custom settings view.
- `SettingsMixin`: Stores hospital-wide configuration (unit system, cooldown seconds, default bin catalog JSON, MMIS export delimiter/columns).
- `UrlsMixin`: Mounts custom DRF endpoints under `/plugin/kanban-planogram/api/`.
- `BarcodeMixin`: Handles custom `KANBAN:<location_pk>` barcode scans for one-scan replenishment triggers and put-away confirmation.
- `AppMixin` (Phase 5): Registers persistent Django models (`ReplenishmentEvent`, `BinTemplate`) for hospital-wide analytics and audit history.

### 2.3 Target Directory Structure

```text
inventree-kanban-planogram/
├── DEVELOPMENT_PLAN.md
├── pyproject.toml
├── setup.cfg
├── MANIFEST.in
├── biome.json
├── kanban_planogram/
│   ├── __init__.py               # PLUGIN_VERSION constant
│   ├── core.py                   # KanbanPlanogramPlugin & mixin hooks
│   ├── api.py                    # DRF APIView / GenericAPIView endpoints
│   ├── serializers.py            # Payload validation & layout math checks
│   ├── services/
│   │   ├── __init__.py
│   │   ├── geometry.py           # Server-side collision, overflow & snapping math
│   │   ├── kanban_state.py       # 2-Bin state machine & transition guards
│   │   └── mmis_export.py        # CSV/JSON pick-list & ERP export formatter
│   ├── fixtures/
│   │   └── ed_seed_catalog.py    # Standard wire racks & plastic bin templates
│   ├── models.py                 # Phase 5 AppMixin models
│   ├── tests/
│   │   ├── test_geometry.py
│   │   ├── test_kanban_state.py
│   │   ├── test_api.py
│   │   └── test_barcode.py
│   └── static/                   # Compiled Vite assets (gitignored or built at release)
└── frontend/
    ├── package.json
    ├── tsconfig.json
    ├── vite.config.ts
    └── src/
        ├── index.ts              # Exported InvenTree render entrypoints
        ├── types/
        │   └── planogram.ts      # Shared TS interfaces matching DRF serializers
        ├── api/
        │   └── client.ts         # Typed Axios wrapper using context.api
        ├── utils/
        │   ├── geometry.ts       # Pure client-side mm-to-px, snap & collision math
        │   ├── pdfExport.ts      # Annotated rack elevation PDF builder
        │   └── offlineQueue.ts   # IndexedDB scan queue for ED Wi-Fi dead zones
        ├── components/
        │   ├── RackCanvas.tsx    # Konva Stage, wire posts, shelves, golden zone
        │   ├── BinNode.tsx       # Draggable/clickable proportional Kanban bin
        │   ├── BinInspector.tsx  # Mantine Drawer for Part assignment & state actions
        │   ├── RackToolbar.tsx   # Mode toggle, search highlight, undo/redo, save, print
        │   └── BinCatalogModal.tsx
        ├── panels/
        │   └── PlanogramPanel.tsx        # Entrypoint: renderPlanogramPanel
        ├── widgets/
        │   └── ReplenishWidget.tsx       # Entrypoint: renderReplenishWidget
        └── __tests__/
            ├── geometry.test.ts
            └── PlanogramPanel.test.tsx
```

---

## 3. Data Model, Location Taxonomy & State Machine

### 3.1 Standardized Location Naming Taxonomy

Every physical supply location uses native InvenTree `StockLocation` parent-child nesting with machine-parseable `name` / `custom_icon` conventions:

```text
Hospital (MAIN)
 └── Nursing Unit (ED)
      └── Supply Room (TRAUMA-1)
           └── Wire Rack (MAIN-ED-TRAUMA1-R03)     <-- node_type: "wire_rack"
                ├── Bin Slot (MAIN-ED-TRAUMA1-R03-S2-B01) <-- node_type: "kanban_bin"
                └── Bin Slot (MAIN-ED-TRAUMA1-R03-S2-B02) <-- node_type: "kanban_bin"
```

*Note:* Barcodes are bound to the **Bin Slot `StockLocation`** (`KANBAN:<location_pk>`), NOT solely to the manufacturer product barcode. This guarantees product substitutions during medical supply shortages do not invalidate physical bin labels or rack coordinates.

### 3.2 `StockLocation.metadata` JSON Schemas

All plugin metadata lives under the top-level key `"kanban_planogram"` inside `StockLocation.metadata` (to avoid collisions with other plugins).

#### Rack Node (`node_type: "wire_rack"`)
```json
{
  "kanban_planogram": {
    "schema_version": 1,
    "node_type": "wire_rack",
    "rack_code": "MAIN-ED-TRAUMA1-R03",
    "layout_version": 4,
    "dimensions_mm": {
      "width": 1219,
      "depth": 457,
      "height": 1829
    },
    "golden_zone_mm": {
      "min_elevation": 760,
      "max_elevation": 1450
    },
    "shelves": [
      { "index": 1, "label": "S1 (Top)", "elevation_mm": 1650, "clearance_mm": 300 },
      { "index": 2, "label": "S2 (Eye)", "elevation_mm": 1300, "clearance_mm": 320 },
      { "index": 3, "label": "S3 (Waist)", "elevation_mm": 950, "clearance_mm": 320 },
      { "index": 4, "label": "S4 (Low)", "elevation_mm": 550, "clearance_mm": 370 },
      { "index": 5, "label": "S5 (Bottom)", "elevation_mm": 150, "clearance_mm": 370 }
    ]
  }
}
```

#### Bin Node (`node_type: "kanban_bin"`, direct child of Rack `StockLocation`)
```json
{
  "kanban_planogram": {
    "schema_version": 1,
    "node_type": "kanban_bin",
    "bin_template_id": "QUANTUM-QUS230",
    "shelf_index": 2,
    "x_offset_mm": 280,
    "width_mm": 140,
    "height_mm": 127,
    "depth_mm": 276,
    "layout_mode": "front_back_2bin",
    "assigned_part_pk": 412,
    "bin_qty": 25,
    "kanban_state": "STOCKED",
    "state_updated_at": "2026-11-27T14:22:10Z",
    "state_updated_by": "nurse_jdoe",
    "mmis_item_number": "MED-0048192",
    "warehouse_aisle": "CS-A04-S2",
    "clinical_synonyms": ["4x4 gauze", "sterile sponge"]
  }
}
```

### 3.3 2-Bin Kanban State Machine

Valid `kanban_state` enum values and deterministic transitions:

| Current State | Trigger Action | Next State | Side Effects & Rules |
| :--- | :--- | :--- | :--- |
| `STOCKED` | `trigger` (Empty Bin A scan or UI button) | `TRIGGERED` | Records timestamp/user; queues pick order for `bin_qty` units. |
| `TRIGGERED` | `trigger` within cooldown (default `300s`) | `TRIGGERED` | **No-op** (idempotent duplicate scan guard). Returns HTTP `200` with `duplicate: true`. |
| `TRIGGERED` | `trigger` after cooldown OR `force_stockout=true` | `STOCKOUT_ALERT` | Escalates priority to **STAT** (Red banner in Central Supply widget). |
| `TRIGGERED` or `STOCKOUT_ALERT` | `start_pick` (Central Supply locks batch) | `PICKING` | Assigns picker user; locks item onto active replenishment cart. |
| `TRIGGERED`, `PICKING`, or `STOCKOUT_ALERT` | `restock` (Put-away scan at ED rack) | `STOCKED` | Resets state; optionally creates/transfers InvenTree `StockItem` with lot/expiry; logs cycle time. |
| Any State | `reset` (Admin override) | `STOCKED` | Requires `stock.change_stocklocation` permission; logs audit note. |

---

## 4. Backend Specification (Django / DRF)

### 4.1 Plugin Settings (`SettingsMixin`)

Define `SETTINGS` in `kanban_planogram/core.py`:

- `DISPLAY_UNIT`: Choice (`mm` | `in`, default `in` for US hospitals; internal math always remains in integer millimeters).
- `SNAP_GRID_MM`: Integer (default `10`).
- `DUPLICATE_SCAN_COOLDOWN_SEC`: Integer (default `300`).
- `ENABLE_AUTO_STOCK_TRANSFER`: Boolean (default `False` for Phase 1–3; when `True`, `restock` transfers `bin_qty` from a configured Central Supply `StockLocation`).
- `CENTRAL_SUPPLY_LOCATION`: Model (`stock.stocklocation`, nullable).
- `BIN_CATALOG_JSON`: String (JSON array of standard bin templates; initialized from `fixtures/ed_seed_catalog.py`).

### 4.2 Custom REST API Contract (`UrlsMixin`)

Mount all routes under `/plugin/kanban-planogram/api/` with standard InvenTree session/token authentication (`IsAuthenticated`) and model-level permission checks:

#### 1. `GET /rack/<int:pk>/layout/`
- **Permissions:** `stock.view_stocklocation`
- **Response (`200 OK`):**
  ```json
  {
    "rack_pk": 15,
    "rack_name": "MAIN-ED-TRAUMA1-R03",
    "pathstring": "MAIN/ED/TRAUMA-1/MAIN-ED-TRAUMA1-R03",
    "layout_version": 4,
    "dimensions_mm": { "width": 1219, "depth": 457, "height": 1829 },
    "golden_zone_mm": { "min_elevation": 760, "max_elevation": 1450 },
    "shelves": [ /* array of ShelfSpec */ ],
    "bins": [
      {
        "location_pk": 101,
        "name": "MAIN-ED-TRAUMA1-R03-S2-B01",
        "barcode_payload": "KANBAN:101",
        "shelf_index": 2,
        "x_offset_mm": 0,
        "width_mm": 140,
        "height_mm": 127,
        "depth_mm": 276,
        "bin_template_id": "QUANTUM-QUS230",
        "layout_mode": "front_back_2bin",
        "assigned_part": {
          "pk": 412,
          "name": "Gauze Sponge 4x4 Sterile",
          "IPN": "MED-0048192",
          "thumbnail": "/media/part_images/412.thumbnail.png"
        },
        "bin_qty": 25,
        "kanban_state": "TRIGGERED",
        "state_updated_at": "2026-11-27T14:22:10Z",
        "mmis_item_number": "MED-0048192",
        "warehouse_aisle": "CS-A04-S2",
        "clinical_synonyms": ["4x4 gauze", "sterile sponge"]
      }
    ]
  }
  ```

#### 2. `PUT /rack/<int:pk>/layout/`
- **Permissions:** `stock.change_stocklocation`
- **Request Body:** `{ "layout_version": 4, "dimensions_mm": {...}, "shelves": [...], "bins": [ { "location_pk": 101, "shelf_index": 2, "x_offset_mm": 150, ... } ] }`
- **Validation Rules (`services/geometry.py`):**
  1. **Optimistic Locking:** If request `layout_version != current_layout_version`, return `409 Conflict` with current server payload.
  2. **Shelf Existence:** Every bin's `shelf_index` must exist in `shelves`.
  3. **Bounds Check:** For every bin $i$ on shelf $s$, enforce $0 \le x_i$ and $x_i + w_i \le W_{\text{rack}}$, and bin height $h_i \le \text{clearance}_s$, and bin depth $d_i \le D_{\text{rack}}$ (or $2 \cdot d_i \le D_{\text{rack}}$ when `layout_mode == "front_back_2bin"` and the bin template represents a single-bin depth; document clearly whether `depth_mm` is combined 2-bin depth).
  4. **Collision Check:** For any two distinct bins $i, j$ on the same shelf $s$, assert non-overlap:
     $$x_i + w_i \le x_j \quad \text{or} \quad x_j + w_j \le x_i$$
  5. **Atomic Transaction:** Wrap all child `StockLocation` metadata saves and `layout_version + 1` increment inside `django.db.transaction.atomic()`.
- **Response:** `200 OK` with updated layout object (or `400 Bad Request` with structured `conflicts` array naming overlapping `location_pk` pairs).

#### 3. `POST /bin/<int:pk>/trigger/`
- **Permissions:** `stock.view_stocklocation` (or dedicated clinical scanner group)
- **Request Body:** `{ "force_stockout": false, "source": "barcode" | "ui" }`
- **Response (`200 OK`):** `{ "location_pk": 101, "previous_state": "STOCKED", "kanban_state": "TRIGGERED", "duplicate": false, "state_updated_at": "..." }`

#### 4. `POST /bin/<int:pk>/pick/` & `POST /bin/<int:pk>/restock/`
- **Permissions:** `stock.change_stockitem`
- **Restock Request Body:** `{ "batch_code": "LOT2026A", "expiry_date": "2028-06-30", "quantity_override": null }`
- **Response (`200 OK`):** Updated bin state and optional transfer summary.

#### 5. `GET /replenishment/queue/`
- **Query Params:** `?unit_pk=<int>&sort=pick_route|putaway_route|age&state=TRIGGERED,STOCKOUT_ALERT,PICKING`
- **Sorting Logic:**
  - `pick_route`: Priority (`STOCKOUT_ALERT` first) $\rightarrow$ `warehouse_aisle` ASC $\rightarrow$ `mmis_item_number` ASC.
  - `putaway_route`: `rack_code` ASC $\rightarrow$ `shelf_index` ASC $\rightarrow$ `x_offset_mm` ASC.
- **Response (`200 OK`):** Summary metrics (`total_open`, `stockout_count`, `oldest_trigger_minutes`) + sorted queue array.

#### 6. `GET /replenishment/export/`
- **Query Params:** `?format=csv|json&unit_pk=<int>`
- **Response:** Downloadable CSV (`text/csv`) containing columns: `unit,rack_code,shelf_index,bin_name,mmis_item_number,part_name,bin_qty,warehouse_aisle,kanban_state,triggered_at`.

### 4.3 `BarcodeMixin` Protocol

Implement `scan(self, barcode_data: str)` in `kanban_planogram/core.py`:
- Match prefix `KANBAN:<pk>` (case-insensitive regex `^KANBAN:(\d+)$`).
- Look up `StockLocation(pk=pk)` and verify `node_type == "kanban_bin"`.
- Return structured InvenTree barcode response identifying the `stocklocation` and triggering the appropriate state action depending on user role or endpoint context (dedicated endpoint `/plugin/kanban-planogram/api/barcode/scan/` accepts `{ "barcode": "KANBAN:101", "mode": "trigger" | "restock" }` for single-scan kiosk workflows).

### 4.4 `UserInterfaceMixin` Registration

```python
# Conceptual contract for kanban_planogram/core.py
def get_ui_panels(self, request, context: dict, **kwargs):
    if context.get('model') != 'stocklocation':
        return []
    # Check if StockLocation metadata has node_type == 'wire_rack'
    # OR allow enabling rack setup on any empty/room StockLocation for admins
    return [
        {
            'key': 'kanban-rack-planogram',
            'title': 'Rack Planogram',
            'description': 'Interactive 2-bin Kanban wire-rack elevation',
            'icon': 'ti:layout-grid:outline',
            'source': self.plugin_static_file('index.js:renderPlanogramPanel'),
            'context': {
                'can_edit': request.user.has_perm('stock.change_stocklocation'),
                'display_unit': self.get_setting('DISPLAY_UNIT'),
                'snap_grid_mm': int(self.get_setting('SNAP_GRID_MM') or 10),
            }
        }
    ]
```

Also register `get_ui_dashboard_items` pointing to `self.plugin_static_file('index.js:renderReplenishWidget')`.

---

## 5. Frontend Specification (React / TypeScript / Mantine / Konva)

### 5.1 Vite Configuration & Runtime Isolation

- Preserve the `vite.config.ts` structure generated by `inventree-plugin-creator` so `react`, `react-dom`, `@mantine/core`, and `@mantine/hooks` resolve to InvenTree's global runtime modules rather than bundling duplicate React trees.
- Always consume API requests through `context.api` (the pre-authenticated Axios instance passed in `InvenTreePluginContext`) so CSRF tokens and session/token headers work automatically.

### 5.2 Coordinate System & Scaling Math (`frontend/src/utils/geometry.ts`)

Keep all geometric state in **millimeters** and compute pixel coordinates dynamically via a pure scale factor $s$:

$$s = \min\left(\frac{W_{\text{viewport}} - 2 P}{W_{\text{rack}}}, \; \frac{H_{\text{viewport}} - 2 P}{H_{\text{rack}}}\right)$$

where $P$ is canvas padding (e.g., `48px` for vertical elevation ruler ticks and shelf labels).

- **X-axis mapping:** $x_{\text{px}} = P + x_{\text{mm}} \cdot s$
- **Y-axis mapping (bottom-up elevation to top-down canvas):**
  $$y_{\text{shelf,px}} = P + (H_{\text{rack}} - \text{elevation}_{\text{mm}}) \cdot s$$
  A bin of height $h_{\text{mm}}$ sitting on that shelf renders with top-left coordinate:
  $$y_{\text{bin,px}} = y_{\text{shelf,px}} - h_{\text{mm}} \cdot s$$
- **Snap Grid:** On drag move/end, clamp to rack bounds and snap horizontally:
  $$x_{\text{snapped}} = \text{clamp}\left(\text{round}\left(\frac{x_{\text{mm}}}{G}\right) \cdot G, \; 0, \; W_{\text{rack}} - w_{\text{mm}}\right)$$
  where $G$ is `snap_grid_mm` (default `10`).

### 5.3 Visual Design & Operating Modes

#### Color Semantics (High-Contrast, Colorblind-Safe Icons + Fill)
- `STOCKED`: Soft Green fill (`#EBFBEE`) + Green border (`#2F9E44`) + check badge.
- `TRIGGERED`: Amber fill (`#FFF9DB`) + Amber border (`#F08C00`) + clock/refresh badge.
- `PICKING`: Blue fill (`#E7F5FF`) + Blue border (`#1971C2`) + cart badge.
- `STOCKOUT_ALERT`: Red fill (`#FFF5F5`) + Red thick border (`#E03131`) + pulsing alert badge.
- **Unassigned Bin:** Dashed gray outline (`#ADB5BD`).
- **Golden Zone Overlay (Toggleable):** Translucent warm band spanning `golden_zone_mm.min_elevation` to `max_elevation` behind the wire shelves to guide ergonomic placement of high-frequency ED trauma supplies.

#### Mode 1: Clinical / Read-Only Mode (Default)
- Dragging is disabled.
- **Instant Item Finder:** Search input filters by Part name, IPN, `mmis_item_number`, or `clinical_synonyms`. Matching bins highlight brightly while non-matching bins dim to `0.25` opacity.
- **Quick Click Inspector:** Clicking a bin opens `BinInspector` (Mantine Drawer) displaying Part thumbnail, SKU, `bin_qty`, current state, last trigger timestamp, and one-click **"Trigger Replenish"** or **"Confirm Restock"** buttons.
- **HID Barcode Kiosk Listener:** Optional toggle ("Kiosk Scan Mode") listens for rapid keystroke bursts ending in `Enter` matching `KANBAN:<pk>` and dispatches `POST /bin/<pk>/trigger/` with audio/visual confirmation toast.

#### Mode 2: Planogram Design / Edit Mode (Requires `can_edit`)
- Drag bins horizontally along a shelf or vertically between shelves.
- Live red outline + tooltip warning when hovering over an overlapping bin or exceeding shelf height clearance; invalid drops snap back smoothly to last valid position.
- **Undo / Redo Stack:** Client-side history array (`max 25 states`) with `Ctrl+Z` / `Ctrl+Y` shortcuts.
- **Add / Configure Bin:** Toolbar button opens a modal to pick a `BinTemplate` from the catalog, create a child `StockLocation` via InvenTree's standard `POST /api/stock/location/`, and place it in the first open shelf slot.
- **Dirty State Guard:** Unsaved changes show a sticky amber banner with **"Save Layout"** (`PUT /rack/<pk>/layout/`) and **"Discard"**.

#### Printable Rack Guide Export (`utils/pdfExport.ts`)
- Renders a clean high-DPI snapshot of the Konva stage onto a Landscape Letter (`11 x 8.5 in`) PDF via `jspdf`, paired with:
  - Header: Hospital Unit, Rack Code, `layout_version`, Print Date.
  - Table Footer / Page 2: Shelf-by-shelf SKU index (`Slot | Item Name | MMIS # | Bin Qty | Bin Template`).

### 5.4 Central Supply Dashboard Widget (`ReplenishWidget.tsx`)
- Displays KPI badges (`Open Triggers`, `STAT Stockouts`, `Oldest Trigger Age`).
- Unit filter dropdown (`All Units`, `ED`, etc.) + Route Toggle (`Warehouse Pick Order` vs. `ED Put-Away Order`).
- Inline action buttons per row: **"Start Pick"**, **"Mark Restocked"**, and **"Export CSV"**.
- Auto-polls `/replenishment/queue/` every `30s` (with manual refresh button).

---

## 6. Reference Seed Catalog (`fixtures/ed_seed_catalog.py`)

Pre-seed these standard hospital wire racks and plastic Kanban bins (dimensions in integer millimeters) for tests and the ED pilot:

### Standard Wire Racks
| ID | Description | Width (mm) | Depth (mm) | Height (mm) | Default Shelves |
| :--- | :--- | :---: | :---: | :---: | :---: |
| `METRO-48x18x72` | 48" W x 18" D x 72" H Chrome Wire | `1219` | `457` | `1829` | 5 |
| `METRO-48x24x72` | 48" W x 24" D x 72" H Chrome Wire | `1219` | `610` | `1829` | 5 |
| `METRO-60x24x72` | 60" W x 24" D x 72" H Chrome Wire | `1524` | `610` | `1829` | 5 |
| `METRO-36x18x72` | 36" W x 18" D x 72" H Chrome Wire | `914` | `457` | `1829` | 5 |

### Standard 2-Bin Kanban Containers
| Template ID | Description | Width (mm) | Depth (mm) | Height (mm) | Layout Mode |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `QUANTUM-QUS210` | Small Bin (4.125" x 5.375" x 3") | `105` | `137` | `76` | `front_back_2bin` |
| `QUANTUM-QUS220` | Medium-Small Bin (4.125" x 7.375" x 3") | `105` | `187` | `76` | `front_back_2bin` |
| `QUANTUM-QUS230` | Standard Medium Bin (5.5" x 10.875" x 5") | `140` | `276` | `127` | `front_back_2bin` |
| `QUANTUM-QUS235` | Wide Medium Bin (11" x 10.875" x 5") | `279` | `276` | `127` | `front_back_2bin` |
| `QUANTUM-QUS240` | Large Bin (8.25" x 14.75" x 7") | `210` | `375` | `178` | `side_by_side_2bin` |
| `QUANTUM-QSB105` | Deep Shelf Bin (6.625" x 17.875" x 4") | `168` | `454` | `102` | `divided_single_bin` |

*Depth Validation Convention:* For `front_back_2bin`, total required shelf depth is $2 \cdot d_{\text{bin}}$ unless `d_bin` exceeds half the shelf depth, in which case `side_by_side_2bin` (width $2 \cdot w_{\text{bin}}$) or `divided_single_bin` (single deep bin with center divider card) must be used. Implement this rule explicitly in `services/geometry.py`.

---

## 7. Phased Implementation Plan & Verification Gates

Execute each phase sequentially. Do not proceed to the next phase until all verification commands pass.

### Phase 0: Dev Environment & Plugin Scaffolding
- [ ] **Task 0.1:** Verify local Dockerized InvenTree `1.7.x` development stack is running and accessible, with Admin Center setting **"Enable interface integration"** toggled ON.
- [ ] **Task 0.2:** Scaffold the plugin using `create-inventree-plugin` with package name `inventree-kanban-planogram`, module `kanban_planogram`, and mixins `UserInterfaceMixin`, `SettingsMixin`, `UrlsMixin`, `BarcodeMixin`.
- [ ] **Task 0.3:** Install plugin in editable mode (`pip install -e .`) inside the InvenTree Python environment and activate it in Admin Center.
- [ ] **Task 0.4:** Install frontend dependencies (`konva`, `react-konva`, `jspdf`, `vitest`, `@testing-library/react`) inside `frontend/`.
- [ ] **Task 0.5:** Verify placeholder `renderPlanogramPanel` renders inside a `StockLocation` detail page.
- **Verification Gate:**
  ```bash
  cd frontend && npm run build && npx tsc --noEmit
  pytest kanban_planogram/tests/
  ```

### Phase 1: Geometry Engine, Schemas & Read-Only Planogram
- [ ] **Task 1.1:** Implement `fixtures/ed_seed_catalog.py` and a management/seed script that populates 1 sample Hospital -> ED -> Trauma Room -> 2 Wire Racks (`METRO-48x18x72`, `METRO-60x24x72`) with 12 sample Kanban bins and Parts.
- [ ] **Task 1.2:** Implement `kanban_planogram/services/geometry.py` (bounds validation, shelf clearance validation, 2-bin depth rules, and horizontal overlap detection) with full unit tests in `tests/test_geometry.py`.
- [ ] **Task 1.3:** Implement `GET /plugin/kanban-planogram/api/rack/<pk>/layout/` and DRF serializers in `api.py` and `serializers.py`.
- [ ] **Task 1.4:** Implement pure TypeScript coordinate/scaling helpers (`frontend/src/utils/geometry.ts`) with Vitest unit tests (`geometry.test.ts`).
- [ ] **Task 1.5:** Build read-only `RackCanvas.tsx`, `BinNode.tsx`, `RackToolbar.tsx` (search highlight + golden zone toggle + `mm`/`in` toggle), and `BinInspector.tsx`.
- [ ] **Task 1.6:** Wire `PlanogramPanel.tsx` into `UserInterfaceMixin.get_ui_panels`.
- **Verification Gate:**
  - `pytest kanban_planogram/tests/test_geometry.py kanban_planogram/tests/test_api.py` passes with 100% pass rate.
  - `cd frontend && npm test && npm run build` passes.
  - Manual/Playwright check: Opening seeded ED rack displays all 5 wire shelves and 12 bins to scale in `< 500ms`, and searching `"4x4 gauze"` highlights the exact bin.

### Phase 2: Drag-and-Drop Planogram Editor & Print Engine
- [ ] **Task 2.1:** Implement `PUT /plugin/kanban-planogram/api/rack/<pk>/layout/` with atomic saves, server-side `geometry.py` checks, and `409 Conflict` optimistic locking on `layout_version`.
- [ ] **Task 2.2:** Add **Design / Edit Mode** to `RackCanvas.tsx` and `BinNode.tsx`: drag-and-drop with `snap_grid_mm`, live red collision feedback, shelf-to-shelf dragging, and snap-back on invalid drop.
- [ ] **Task 2.3:** Implement client-side Undo/Redo stack (`Ctrl+Z` / `Ctrl+Y`) and unsaved changes warning banner.
- [ ] **Task 2.4:** Build `BinCatalogModal.tsx` and Rack Setup Wizard (allows converting any blank `StockLocation` into a `wire_rack` from the UI and adding/deleting child `kanban_bin` locations).
- [ ] **Task 2.5:** Implement `frontend/src/utils/pdfExport.ts` for one-click laminated rack guide PDF generation + button linking to InvenTree's native label printing dialog for bin cards.
- **Verification Gate:**
  - `test_api.py` covers valid layout save, overlapping bin rejection (`400`), out-of-bounds rejection (`400`), and stale `layout_version` rejection (`409`).
  - User can convert a new `StockLocation` into a rack, drag bins across shelves, save, reload the page with persisted coordinates, and export a legible PDF rack guide.

### Phase 3: 2-Bin Trigger Engine, Barcode Scanning & Central Supply UI
- [ ] **Task 3.1:** Implement `kanban_planogram/services/kanban_state.py` covering all state machine transitions and duplicate-scan cooldown protection; write exhaustive unit tests in `tests/test_kanban_state.py`.
- [ ] **Task 3.2:** Implement `POST /bin/<pk>/trigger/`, `POST /bin/<pk>/pick/`, `POST /bin/<pk>/restock/`, `GET /replenishment/queue/`, and `GET /replenishment/export/`.
- [ ] **Task 3.3:** Implement `BarcodeMixin` handler and `/barcode/scan/` endpoint for `KANBAN:<location_pk>` cards; write tests in `tests/test_barcode.py`.
- [ ] **Task 3.4:** Add **"Trigger Replenish"** and **"Confirm Restock"** actions to `BinInspector.tsx` and add Kiosk HID barcode scanner listener in `PlanogramPanel.tsx`.
- [ ] **Task 3.5:** Build `ReplenishWidget.tsx` (dashboard widget) with KPI summary, unit filter, pick-route vs. put-away-route toggle, inline pick/restock actions, and CSV download.
- **Verification Gate:**
  - Full end-to-end integration test passes: `STOCKED` $\rightarrow$ `KANBAN:<pk>` scan $\rightarrow$ `TRIGGERED` $\rightarrow$ appears in `ReplenishWidget` & CSV export $\rightarrow$ `start_pick` $\rightarrow$ `PICKING` $\rightarrow$ `restock` $\rightarrow$ `STOCKED`.
  - Duplicate scan within cooldown returns `duplicate: true` without raising `STOCKOUT_ALERT`.

### Phase 4: Resilience, Offline Queue & ED Pilot Hardening
- [ ] **Task 4.1:** Implement `frontend/src/utils/offlineQueue.ts` (IndexedDB queue) so scans captured during brief ED Wi-Fi dropouts automatically replay with original timestamps once connectivity resumes.
- [ ] **Task 4.2:** Add accessibility & tablet responsiveness pass (minimum `44x44px` touch targets on Mantine buttons, high-contrast status badges).
- [ ] **Task 4.3:** Add automated Playwright E2E smoke test covering rack render, search highlight, drag-and-drop save, trigger scan, and dashboard queue update.
- **Verification Gate:**
  - Simulated offline scan queues locally and syncs cleanly when network reconnects.
  - All backend, frontend unit, and E2E tests pass in CI.

### Phase 5: Hospital-Wide Scale & Packaging
- [ ] **Task 5.1:** Enable `AppMixin` and create Django migrations for `ReplenishmentEvent` (immutable audit log of every trigger/pick/restock with cycle duration for bin right-sizing analytics) and `BinTemplate` models.
- [ ] **Task 5.2:** Add unit-level analytics endpoint (`GET /analytics/velocity/?unit_pk=<int>&days=30`) identifying bins with frequent `STOCKOUT_ALERT` events (candidates for upsizing `bin_qty`).
- [ ] **Task 5.3:** Build distributable Python wheel (`cd frontend && npm run build && cd .. && python -m build`) and verify clean installation in a fresh Dockerized InvenTree container with zero manual file copying.
- **Verification Gate:**
  - `pip install dist/inventree_kanban_planogram-*.whl` installs cleanly on a fresh InvenTree instance, runs migrations cleanly, and activates with all UI panels functional.

---

## 8. Packaging & Deployment Commands

```bash
# 1. Frontend production build (outputs bundles into kanban_planogram/static/)
cd frontend
npm ci
npx tsc --noEmit
npm test
npm run build
cd ..

# 2. Backend test suite
pytest kanban_planogram/tests/

# 3. Build distributable wheel for hospital staging/production Docker image
python -m build
```

### Hospital Deployment Checklist (Non-Code)
- Enforce SAML/OIDC SSO at the InvenTree host level (e.g., Entra ID / Okta / ADFS).
- Restrict `stock.change_stocklocation` (Edit Planogram Mode) to Materials Management / Supply Chain Admins; grant ED clinical staff view + trigger permissions only.
- Confirm zero patient data fields are configured in InvenTree custom parameters or notes.