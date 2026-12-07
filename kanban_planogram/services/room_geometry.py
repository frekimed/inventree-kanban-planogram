"""Pure server-side 2D supply room floorplan geometry & collision validation.

All physical measurements are integer millimeters. Supports arbitrary 90-degree
rotations for Metro wire racks (and future cabinets / carts) on a 2D floorplan.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any

VALID_ROTATIONS = frozenset({0, 90, 180, 270})
VALID_DOOR_WALLS = frozenset({'north', 'south', 'east', 'west'})
VALID_WALL_KINDS = frozenset({'wall', 'partition', 'doorway'})


def default_perimeter_walls(
    room_w: int,
    room_d: int,
    door_wall: str = 'south',
    door_offset_mm: int = 1800,
    door_width_mm: int = 914,
) -> list[dict[str, Any]]:
    """Build editable 4-wall room perimeter segments with an optional entry doorway."""
    w = max(600, int(room_w))
    d = max(600, int(room_d))
    dw = max(300, min(int(door_width_mm), max(300, min(w, d) - 200)))
    walls: list[dict[str, Any]] = []

    def _split_wall(
        prefix: str,
        x1: int,
        y1: int,
        x2: int,
        y2: int,
        has_door: bool,
    ) -> None:
        if not has_door:
            walls.append(
                {
                    'id': f'wall-{prefix}',
                    'x1_mm': x1,
                    'y1_mm': y1,
                    'x2_mm': x2,
                    'y2_mm': y2,
                    'thickness_mm': 120,
                    'kind': 'wall',
                    'label': '',
                }
            )
            return

        horizontal = y1 == y2
        span = abs(x2 - x1) if horizontal else abs(y2 - y1)
        clamped_offset = max(100, min(int(door_offset_mm), max(100, span - dw - 100)))
        door_end = min(span, clamped_offset + dw)

        if horizontal:
            if clamped_offset > 0:
                walls.append(
                    {
                        'id': f'wall-{prefix}-a',
                        'x1_mm': 0,
                        'y1_mm': y1,
                        'x2_mm': clamped_offset,
                        'y2_mm': y2,
                        'thickness_mm': 120,
                        'kind': 'wall',
                        'label': '',
                    }
                )
            walls.append(
                {
                    'id': f'door-{prefix}',
                    'x1_mm': clamped_offset,
                    'y1_mm': y1,
                    'x2_mm': door_end,
                    'y2_mm': y2,
                    'thickness_mm': 120,
                    'kind': 'doorway',
                    'label': 'Entry Door',
                }
            )
            if door_end < w:
                walls.append(
                    {
                        'id': f'wall-{prefix}-b',
                        'x1_mm': door_end,
                        'y1_mm': y1,
                        'x2_mm': w,
                        'y2_mm': y2,
                        'thickness_mm': 120,
                        'kind': 'wall',
                        'label': '',
                    }
                )
        else:
            if clamped_offset > 0:
                walls.append(
                    {
                        'id': f'wall-{prefix}-a',
                        'x1_mm': x1,
                        'y1_mm': 0,
                        'x2_mm': x2,
                        'y2_mm': clamped_offset,
                        'thickness_mm': 120,
                        'kind': 'wall',
                        'label': '',
                    }
                )
            walls.append(
                {
                    'id': f'door-{prefix}',
                    'x1_mm': x1,
                    'y1_mm': clamped_offset,
                    'x2_mm': x2,
                    'y2_mm': door_end,
                    'thickness_mm': 120,
                    'kind': 'doorway',
                    'label': 'Entry Door',
                }
            )
            if door_end < d:
                walls.append(
                    {
                        'id': f'wall-{prefix}-b',
                        'x1_mm': x1,
                        'y1_mm': door_end,
                        'x2_mm': x2,
                        'y2_mm': d,
                        'thickness_mm': 120,
                        'kind': 'wall',
                        'label': '',
                    }
                )

    _split_wall('north', 0, 0, w, 0, door_wall == 'north')
    _split_wall('east', w, 0, w, d, door_wall == 'east')
    _split_wall('south', 0, d, w, d, door_wall == 'south')
    _split_wall('west', 0, 0, 0, d, door_wall == 'west')
    return walls


@dataclass(frozen=True)
class RoomGeometryConflict:
    """Structured 2D floorplan collision or bounds violation."""

    code: str
    message: str
    location_pks: list[int]

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def rotated_footprint_mm(
    width_mm: int,
    depth_mm: int,
    rotation_deg: int,
) -> tuple[int, int]:
    """Return top-down (footprint_width_mm, footprint_depth_mm) for a 90-deg rotation."""
    rot = int(rotation_deg) % 360
    if rot not in VALID_ROTATIONS:
        raise ValueError(f'Rotation must be one of 0, 90, 180, 270 (got {rotation_deg}).')
    if rot in (90, 270):
        return (int(depth_mm), int(width_mm))
    return (int(width_mm), int(depth_mm))


def validate_room_layout(
    room_dimensions_mm: dict[str, Any],
    fixtures: list[dict[str, Any]],
    walls: list[dict[str, Any]] | None = None,
) -> list[RoomGeometryConflict]:
    """Validate 2D room bounds, fixture rotations, wall segments, and pairwise AABB collisions."""
    conflicts: list[RoomGeometryConflict] = []

    room_w = int(room_dimensions_mm.get('width', 0))
    room_d = int(room_dimensions_mm.get('depth', 0))
    if room_w <= 0 or room_d <= 0:
        conflicts.append(
            RoomGeometryConflict(
                code='invalid_room_dimensions',
                message=(
                    f'Room width and depth must be positive integers '
                    f'(got width={room_w}, depth={room_d}).'
                ),
                location_pks=[],
            )
        )
        return conflicts

    boxes: list[tuple[int, int, int, int, int]] = []  # (x1, y1, x2, y2, pk)

    for item in fixtures:
        pk = int(item.get('location_pk', 0))
        x_mm = int(item.get('x_mm', 0))
        y_mm = int(item.get('y_mm', 0))
        w_mm = int(item.get('width_mm', 0))
        d_mm = int(item.get('depth_mm', 0))
        rot = int(item.get('rotation_deg', 0))

        if rot not in VALID_ROTATIONS:
            conflicts.append(
                RoomGeometryConflict(
                    code='invalid_rotation',
                    message=f'Fixture {pk} has invalid rotation {rot}° (expected 0, 90, 180, or 270).',
                    location_pks=[pk],
                )
            )
            continue

        if w_mm <= 0 or d_mm <= 0:
            conflicts.append(
                RoomGeometryConflict(
                    code='invalid_fixture_dimensions',
                    message=f'Fixture {pk} dimensions must be positive (got {w_mm}x{d_mm} mm).',
                    location_pks=[pk],
                )
            )
            continue

        foot_w, foot_d = rotated_footprint_mm(w_mm, d_mm, rot)
        if x_mm < 0 or y_mm < 0 or x_mm + foot_w > room_w or y_mm + foot_d > room_d:
            conflicts.append(
                RoomGeometryConflict(
                    code='out_of_bounds',
                    message=(
                        f'Fixture {pk} footprint [{x_mm}, {y_mm}] -> '
                        f'[{x_mm + foot_w}, {y_mm + foot_d}] mm exceeds room '
                        f'[0, 0] -> [{room_w}, {room_d}] mm.'
                    ),
                    location_pks=[pk],
                )
            )

        boxes.append((x_mm, y_mm, x_mm + foot_w, y_mm + foot_d, pk))

    # Pairwise 2D Axis-Aligned Bounding Box overlap detection (touching edges allowed)
    for idx, (ax1, ay1, ax2, ay2, pk_a) in enumerate(boxes):
        for bx1, by1, bx2, by2, pk_b in boxes[idx + 1 :]:
            overlaps_x = ax1 < bx2 and bx1 < ax2
            overlaps_y = ay1 < by2 and by1 < ay2
            if overlaps_x and overlaps_y:
                conflicts.append(
                    RoomGeometryConflict(
                        code='overlap',
                        message=(
                            f'Fixtures {pk_a} and {pk_b} overlap on the 2D room floorplan.'
                        ),
                        location_pks=[pk_a, pk_b],
                    )
                )

    # Validate drawn wall / partition / doorway segments stay inside room canvas bounds
    for idx, wall in enumerate(walls or []):
        x1 = int(wall.get('x1_mm', 0))
        y1 = int(wall.get('y1_mm', 0))
        x2 = int(wall.get('x2_mm', 0))
        y2 = int(wall.get('y2_mm', 0))
        kind = str(wall.get('kind', 'wall'))
        wall_id = str(wall.get('id') or f'wall-{idx}')

        if kind not in VALID_WALL_KINDS:
            conflicts.append(
                RoomGeometryConflict(
                    code='invalid_wall_kind',
                    message=f'Wall {wall_id} has invalid kind {kind!r}.',
                    location_pks=[],
                )
            )
            continue

        if x1 == x2 and y1 == y2:
            conflicts.append(
                RoomGeometryConflict(
                    code='zero_length_wall',
                    message=f'Wall {wall_id} must have non-zero length.',
                    location_pks=[],
                )
            )
            continue

        if (
            x1 < 0
            or y1 < 0
            or x2 < 0
            or y2 < 0
            or x1 > room_w
            or x2 > room_w
            or y1 > room_d
            or y2 > room_d
        ):
            conflicts.append(
                RoomGeometryConflict(
                    code='wall_out_of_bounds',
                    message=(
                        f'Wall {wall_id} ({x1},{y1})->({x2},{y2}) mm exceeds room '
                        f'canvas [0, 0] -> [{room_w}, {room_d}] mm.'
                    ),
                    location_pks=[],
                )
            )

    return conflicts
