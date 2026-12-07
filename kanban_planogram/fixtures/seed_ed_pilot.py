"""Idempotent seed script populating the sample ED Trauma wire-rack pilot data.

Run inside the InvenTree container via:
    python manage.py shell -c "from kanban_planogram.fixtures.seed_ed_pilot import seed_ed_pilot_data; print(seed_ed_pilot_data())"
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from .ed_seed_catalog import (
    BIN_TEMPLATE_BY_ID,
    ED_PILOT_RACKS,
    WIRE_RACK_BY_ID,
    default_bin_catalog_json,
)
from ..services.room_geometry import default_perimeter_walls


def _sync_default_bin_catalog_setting() -> None:
    """Refresh the plugin BIN_CATALOG_JSON setting to the clear-bin catalog."""
    try:
        from plugin.registry import registry

        plugin = registry.get_plugin('kanban-planogram')
        if plugin is not None:
            plugin.set_setting('BIN_CATALOG_JSON', default_bin_catalog_json())
    except (ImportError, AttributeError, RuntimeError):
        pass


def _get_or_create_location(name: str, description: str, parent=None):
    from stock.models import StockLocation

    location, created = StockLocation.objects.get_or_create(
        name=name,
        parent=parent,
        defaults={'description': description},
    )
    if not created and description and location.description != description:
        location.description = description
        location.save()
    return location


def _get_or_create_part(name: str, ipn: str, category):
    from part.models import Part

    part = Part.objects.filter(IPN=ipn).first() or Part.objects.filter(name=name).first()
    if part is not None:
        return part

    return Part.objects.create(
        name=name,
        IPN=ipn,
        description=f'Hospital ED supply SKU ({ipn})',
        category=category,
        active=True,
        purchaseable=True,
        trackable=False,
    )


def seed_ed_pilot_data() -> dict[str, Any]:
    """Populate Hospital -> ED -> TRAUMA-1 -> 2 Metro wire racks with 18 clear Kanban bins."""
    from part.models import PartCategory

    _sync_default_bin_catalog_setting()

    category, _ = PartCategory.objects.get_or_create(
        name='ED Clinical Supplies',
        defaults={'description': 'Non-PHI hospital Emergency Department 2-bin Kanban SKUs'},
    )

    hospital = _get_or_create_location('MAIN', 'Main Hospital Campus')
    unit = _get_or_create_location('ED', 'Emergency Department', parent=hospital)
    room = _get_or_create_location('TRAUMA-1', 'Trauma Bay 1 Supply Room', parent=unit)

    now_iso = datetime.now(tz=timezone.utc).replace(microsecond=0).isoformat().replace('+00:00', 'Z')
    created_racks: list[dict[str, Any]] = []
    total_bins = 0

    for rack_spec in ED_PILOT_RACKS:
        rack_template = WIRE_RACK_BY_ID[rack_spec['rack_template_id']]
        rack_loc = _get_or_create_location(
            name=rack_spec['rack_code'],
            description=rack_spec['description'],
            parent=room,
        )

        rack_meta = dict(rack_loc.metadata or {})
        existing_version = (
            rack_meta.get('kanban_planogram', {}).get('layout_version', 1)
            if isinstance(rack_meta.get('kanban_planogram'), dict)
            else 1
        )
        rack_meta['kanban_planogram'] = {
            'schema_version': 1,
            'node_type': 'wire_rack',
            'rack_code': rack_spec['rack_code'],
            'rack_template_id': rack_spec['rack_template_id'],
            'layout_version': existing_version,
            'dimensions_mm': dict(rack_template['dimensions_mm']),
            'golden_zone_mm': dict(rack_template['golden_zone_mm']),
            'shelves': [dict(s) for s in rack_template['shelves']],
        }
        rack_loc.metadata = rack_meta
        rack_loc.save()

        rack_bin_count = 0
        for bin_spec in rack_spec['bins']:
            template = BIN_TEMPLATE_BY_ID[bin_spec['bin_template_id']]
            bin_name = f"{rack_spec['rack_code']}-{bin_spec['slot_code']}"

            assigned_part_pk = None
            if bin_spec['part_name'] and bin_spec['ipn']:
                part = _get_or_create_part(
                    name=bin_spec['part_name'],
                    ipn=bin_spec['ipn'],
                    category=category,
                )
                assigned_part_pk = part.pk

            bin_loc = _get_or_create_location(
                name=bin_name,
                description=f"Kanban Bin Slot ({bin_spec['bin_template_id']})",
                parent=rack_loc,
            )
            bin_meta = dict(bin_loc.metadata or {})
            bin_meta['kanban_planogram'] = {
                'schema_version': 1,
                'node_type': 'kanban_bin',
                'bin_template_id': bin_spec['bin_template_id'],
                'shelf_index': bin_spec['shelf_index'],
                'x_offset_mm': bin_spec['x_offset_mm'],
                'width_mm': template['width_mm'],
                'height_mm': template['height_mm'],
                'depth_mm': template['depth_mm'],
                'layout_mode': bin_spec['layout_mode'],
                'assigned_part_pk': assigned_part_pk,
                'bin_qty': bin_spec['bin_qty'],
                'kanban_state': bin_spec['kanban_state'],
                'state_updated_at': now_iso,
                'state_updated_by': 'seed_ed_pilot',
                'mmis_item_number': bin_spec['mmis_item_number'],
                'warehouse_aisle': bin_spec['warehouse_aisle'],
                'clinical_synonyms': list(bin_spec['clinical_synonyms']),
            }
            bin_loc.metadata = bin_meta
            bin_loc.save()
            rack_bin_count += 1
            total_bins += 1

        created_racks.append(
            {
                'pk': rack_loc.pk,
                'rack_code': rack_spec['rack_code'],
                'bins': rack_bin_count,
            }
        )

    # Seed default 15' x 12' (4572mm x 3658mm) 2D room floorplan on TRAUMA-1
    if len(created_racks) >= 2:
        room_meta = dict(room.metadata or {})
        existing_room_ver = (
            room_meta.get('kanban_planogram', {}).get('layout_version', 1)
            if isinstance(room_meta.get('kanban_planogram'), dict)
            and room_meta.get('kanban_planogram', {}).get('node_type') == 'supply_room'
            else 1
        )
        room_meta['kanban_planogram'] = {
            'schema_version': 1,
            'node_type': 'supply_room',
            'layout_version': existing_room_ver,
            'dimensions_mm': {'width': 4572, 'depth': 3658},
            'grid_mm': 100,
            'door_wall': 'south',
            'door_offset_mm': 1800,
            'door_width_mm': 914,
            'walls': default_perimeter_walls(4572, 3658, 'south', 1800, 914),
            'fixtures': [
                {
                    'location_pk': created_racks[0]['pk'],
                    'x_mm': 200,
                    'y_mm': 150,
                    'rotation_deg': 0,
                },
                {
                    'location_pk': created_racks[1]['pk'],
                    'x_mm': 3800,
                    'y_mm': 200,
                    'rotation_deg': 90,
                },
            ],
        }
        room.metadata = room_meta
        room.save()

    # Optional Phase 5: sync BinTemplate DB table and seed sample 30-day ReplenishmentEvent history
    seeded_events = 0
    synced_templates = 0
    try:
        from django.db import DatabaseError
        from ..models import BinTemplate, ReplenishmentEvent

        for tpl_id, tpl in BIN_TEMPLATE_BY_ID.items():
            BinTemplate.objects.update_or_create(
                template_id=tpl_id,
                defaults={
                    'manufacturer': tpl.get('manufacturer', ''),
                    'material': tpl.get('material', 'clear'),
                    'description': tpl['description'],
                    'width_mm': int(tpl['width_mm']),
                    'depth_mm': int(tpl['depth_mm']),
                    'height_mm': int(tpl['height_mm']),
                    'layout_mode': tpl['layout_mode'],
                    'is_active': True,
                },
            )
            synced_templates += 1

        if ReplenishmentEvent.objects.count() == 0 and created_racks:
            from stock.models import StockLocation

            now_dt = datetime.now(tz=timezone.utc)
            r03_bins = list(
                StockLocation.objects.filter(parent_id=created_racks[0]['pk']).order_by('name')
            )
            # Generate realistic 30-day velocity history for the first 3 bins on R03
            sample_profiles = [
                # (triggers, stockouts, restocks, avg_cycle_sec) -> high upsize candidate
                (14, 3, 13, 2700),
                # High turnover -> medium watch candidate
                (18, 0, 17, 2100),
                # Healthy baseline
                (6, 0, 6, 1800),
            ]
            for bin_loc, (n_trig, n_stat, n_restock, avg_sec) in zip(
                r03_bins[:3], sample_profiles
            ):
                meta = (bin_loc.metadata or {}).get('kanban_planogram', {})
                part_pk = meta.get('assigned_part_pk')
                part_name = ''
                if part_pk:
                    from part.models import Part

                    p = Part.objects.filter(pk=part_pk).first()
                    part_name = p.name if p else ''
                common = {
                    'location_pk': bin_loc.pk,
                    'bin_name': bin_loc.name,
                    'rack_pk': created_racks[0]['pk'],
                    'rack_code': created_racks[0]['rack_code'],
                    'shelf_index': int(meta.get('shelf_index', 1)),
                    'unit_pk': unit.pk,
                    'unit_name': unit.name,
                    'part_pk': part_pk,
                    'part_name': part_name,
                    'mmis_item_number': str(meta.get('mmis_item_number', '')),
                    'bin_qty': int(meta.get('bin_qty', 25)),
                    'actor_username': 'seed_ed_pilot',
                    'source': 'barcode',
                }
                for i in range(n_trig):
                    ev_time = now_dt - timedelta(days=max(1, 28 - i))
                    ReplenishmentEvent.objects.create(
                        **common,
                        event_type='TRIGGERED',
                        previous_state='STOCKED',
                        new_state='TRIGGERED',
                        occurred_at=ev_time,
                    )
                    seeded_events += 1
                    if i < n_stat:
                        ReplenishmentEvent.objects.create(
                            **common,
                            event_type='STOCKOUT_ALERT',
                            previous_state='TRIGGERED',
                            new_state='STOCKOUT_ALERT',
                            occurred_at=ev_time + timedelta(minutes=20),
                        )
                        seeded_events += 1
                    if i < n_restock:
                        ReplenishmentEvent.objects.create(
                            **common,
                            event_type='RESTOCKED',
                            previous_state='PICKING',
                            new_state='STOCKED',
                            cycle_time_seconds=avg_sec,
                            occurred_at=ev_time + timedelta(seconds=avg_sec),
                        )
                        seeded_events += 1
    except (ImportError, DatabaseError, RuntimeError):
        pass

    return {
        'hospital_pk': hospital.pk,
        'unit_pk': unit.pk,
        'room_pk': room.pk,
        'racks': created_racks,
        'total_bins': total_bins,
        'synced_templates': synced_templates,
        'seeded_events': seeded_events,
    }
