"""Pure server-side geometry, 2-bin depth, clearance, and collision validation.

All measurements are integer millimeters. This module has zero Django ORM
dependencies so it can be tested and invoked cleanly anywhere.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

VALID_LAYOUT_MODES = frozenset(
    {
        'front_back_2bin',
        'side_by_side_2bin',
        'divided_single_bin',
    }
)


@dataclass(frozen=True)
class GeometryConflict:
    """Structured geometry validation conflict returned in HTTP 400 payloads."""

    code: str
    message: str
    location_pks: list[int]
    shelf_index: int | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def effective_footprint_mm(
    width_mm: int,
    depth_mm: int,
    layout_mode: str,
) -> tuple[int, int]:
    """Return (effective_width_mm, required_depth_mm) for a 2-bin layout mode.

    Depth & width convention (Section 6):
    - front_back_2bin: two identical bins placed front-to-back -> width = w, depth = 2*d
    - side_by_side_2bin: two identical bins placed side-by-side -> width = 2*w, depth = d
    - divided_single_bin: single deep bin with center divider card -> width = w, depth = d
    """
    if layout_mode == 'front_back_2bin':
        return (width_mm, depth_mm * 2)
    if layout_mode == 'side_by_side_2bin':
        return (width_mm * 2, depth_mm)
    if layout_mode == 'divided_single_bin':
        return (width_mm, depth_mm)
    raise ValueError(f'Unsupported layout_mode: {layout_mode!r}')


def snap_x_to_grid(
    x_mm: float,
    effective_width_mm: int,
    rack_width_mm: int,
    grid_mm: int = 10,
) -> int:
    """Snap a horizontal offset to grid_mm and clamp inside [0, rack_width - width]."""
    grid = max(1, int(grid_mm))
    max_x = max(0, int(rack_width_mm) - int(effective_width_mm))
    snapped = int(round(x_mm / grid) * grid)
    return max(0, min(snapped, max_x))


def validate_rack_layout(
    dimensions_mm: dict[str, Any],
    shelves: list[dict[str, Any]],
    bins: list[dict[str, Any]],
) -> list[GeometryConflict]:
    """Validate rack bounds, shelf clearances, 2-bin depth rules, and bin collisions.

    Returns an empty list when the layout is valid, or a list of GeometryConflict
    objects describing every violation.
    """
    conflicts: list[GeometryConflict] = []

    rack_w = int(dimensions_mm.get('width', 0))
    rack_d = int(dimensions_mm.get('depth', 0))
    rack_h = int(dimensions_mm.get('height', 0))

    if rack_w <= 0 or rack_d <= 0 or rack_h <= 0:
        conflicts.append(
            GeometryConflict(
                code='invalid_rack_dimensions',
                message=(
                    f'Rack dimensions must be positive integers '
                    f'(got width={rack_w}, depth={rack_d}, height={rack_h}).'
                ),
                location_pks=[],
            )
        )
        return conflicts

    shelf_map: dict[int, dict[str, Any]] = {}
    for shelf in shelves:
        idx = int(shelf['index'])
        elevation = int(shelf.get('elevation_mm', 0))
        clearance = int(shelf.get('clearance_mm', 0))
        if idx in shelf_map:
            conflicts.append(
                GeometryConflict(
                    code='duplicate_shelf_index',
                    message=f'Duplicate shelf index {idx}.',
                    location_pks=[],
                    shelf_index=idx,
                )
            )
            continue
        if elevation < 0 or clearance <= 0:
            conflicts.append(
                GeometryConflict(
                    code='invalid_shelf_spec',
                    message=(
                        f'Shelf {idx} must have elevation_mm >= 0 and clearance_mm > 0 '
                        f'(got elevation_mm={elevation}, clearance_mm={clearance}).'
                    ),
                    location_pks=[],
                    shelf_index=idx,
                )
            )
            continue
        shelf_map[idx] = {
            'index': idx,
            'elevation_mm': elevation,
            'clearance_mm': clearance,
        }

    # Group normalized bins by shelf for overlap detection
    bins_by_shelf: dict[int, list[tuple[int, int, int]]] = {}

    for bin_item in bins:
        loc_pk = int(bin_item.get('location_pk', 0))
        shelf_idx = int(bin_item.get('shelf_index', -1))
        x_mm = int(bin_item.get('x_offset_mm', 0))
        w_mm = int(bin_item.get('width_mm', 0))
        h_mm = int(bin_item.get('height_mm', 0))
        d_mm = int(bin_item.get('depth_mm', 0))
        layout_mode = str(bin_item.get('layout_mode', 'front_back_2bin'))

        if shelf_idx not in shelf_map:
            conflicts.append(
                GeometryConflict(
                    code='invalid_shelf',
                    message=f'Bin {loc_pk} references non-existent shelf index {shelf_idx}.',
                    location_pks=[loc_pk],
                    shelf_index=shelf_idx,
                )
            )
            continue

        if w_mm <= 0 or h_mm <= 0 or d_mm <= 0:
            conflicts.append(
                GeometryConflict(
                    code='invalid_bin_dimensions',
                    message=(
                        f'Bin {loc_pk} dimensions must be positive '
                        f'(got width={w_mm}, height={h_mm}, depth={d_mm}).'
                    ),
                    location_pks=[loc_pk],
                    shelf_index=shelf_idx,
                )
            )
            continue

        if layout_mode not in VALID_LAYOUT_MODES:
            conflicts.append(
                GeometryConflict(
                    code='invalid_layout_mode',
                    message=(
                        f'Bin {loc_pk} has unsupported layout_mode {layout_mode!r}. '
                        f'Expected one of {sorted(VALID_LAYOUT_MODES)}.'
                    ),
                    location_pks=[loc_pk],
                    shelf_index=shelf_idx,
                )
            )
            continue

        eff_w, req_d = effective_footprint_mm(w_mm, d_mm, layout_mode)
        shelf = shelf_map[shelf_idx]

        # 1. Horizontal bounds check
        if x_mm < 0 or x_mm + eff_w > rack_w:
            conflicts.append(
                GeometryConflict(
                    code='out_of_bounds',
                    message=(
                        f'Bin {loc_pk} horizontal span [{x_mm}, {x_mm + eff_w}] mm '
                        f'exceeds rack width [0, {rack_w}] mm.'
                    ),
                    location_pks=[loc_pk],
                    shelf_index=shelf_idx,
                )
            )

        # 2. Vertical shelf clearance check
        if h_mm > shelf['clearance_mm']:
            conflicts.append(
                GeometryConflict(
                    code='height_exceeded',
                    message=(
                        f'Bin {loc_pk} height ({h_mm} mm) exceeds shelf {shelf_idx} '
                        f'clearance ({shelf["clearance_mm"]} mm).'
                    ),
                    location_pks=[loc_pk],
                    shelf_index=shelf_idx,
                )
            )

        # 3. 2-Bin depth check
        if req_d > rack_d:
            if layout_mode == 'front_back_2bin':
                hint = (
                    ' Use side_by_side_2bin or divided_single_bin on this shelf depth.'
                )
            else:
                hint = ''
            conflicts.append(
                GeometryConflict(
                    code='depth_exceeded',
                    message=(
                        f'Bin {loc_pk} ({layout_mode}) requires {req_d} mm depth, '
                        f'exceeding rack depth ({rack_d} mm).{hint}'
                    ),
                    location_pks=[loc_pk],
                    shelf_index=shelf_idx,
                )
            )

        bins_by_shelf.setdefault(shelf_idx, []).append((x_mm, x_mm + eff_w, loc_pk))

    # 4. Pairwise horizontal collision detection on each shelf
    for shelf_idx, spans in bins_by_shelf.items():
        sorted_spans = sorted(spans, key=lambda item: (item[0], item[1], item[2]))
        for idx, (x_i, end_i, pk_i) in enumerate(sorted_spans):
            for x_j, end_j, pk_j in sorted_spans[idx + 1 :]:
                if x_j >= end_i:
                    break
                # Overlap holds since x_i <= x_j < end_i and x_i < end_j
                if x_i < end_j and x_j < end_i:
                    conflicts.append(
                        GeometryConflict(
                            code='overlap',
                            message=(
                                f'Bins {pk_i} [{x_i}, {end_i}] mm and '
                                f'{pk_j} [{x_j}, {end_j}] mm overlap on shelf {shelf_idx}.'
                            ),
                            location_pks=[pk_i, pk_j],
                            shelf_index=shelf_idx,
                        )
                    )

    return conflicts


def find_first_open_slot(
    dimensions_mm: dict[str, Any],
    shelves: list[dict[str, Any]],
    existing_bins: list[dict[str, Any]],
    width_mm: int,
    height_mm: int,
    depth_mm: int,
    layout_mode: str,
    grid_mm: int = 10,
) -> tuple[int, int] | None:
    """Find the first valid (shelf_index, x_offset_mm) slot for a new bin."""
    rack_w = int(dimensions_mm['width'])
    rack_d = int(dimensions_mm['depth'])
    eff_w, req_d = effective_footprint_mm(width_mm, depth_mm, layout_mode)
    if req_d > rack_d or eff_w > rack_w:
        return None

    grid = max(1, int(grid_mm))
    for shelf in sorted(shelves, key=lambda s: int(s['index'])):
        if height_mm > int(shelf['clearance_mm']):
            continue
        shelf_idx = int(shelf['index'])
        occupied = sorted(
            (
                int(b['x_offset_mm']),
                int(b['x_offset_mm'])
                + effective_footprint_mm(
                    int(b['width_mm']),
                    int(b['depth_mm']),
                    str(b.get('layout_mode', 'front_back_2bin')),
                )[0],
            )
            for b in existing_bins
            if int(b['shelf_index']) == shelf_idx
        )
        candidate = 0
        while candidate + eff_w <= rack_w:
            collides = False
            for occ_start, occ_end in occupied:
                if candidate < occ_end and occ_start < candidate + eff_w:
                    # Jump right past the obstacle, rounded up to grid
                    candidate = ((occ_end + grid - 1) // grid) * grid
                    collides = True
                    break
            if not collides:
                return (shelf_idx, candidate)
    return None
