"""Django models for Kanban Planogram audit logging and shared bin templates.

Zero-PHI Guardrail:
    Models strictly track physical hospital supply locations, non-patient SKU
    identifiers, bin dimensions, and unit-level replenishment timestamps.
"""

from __future__ import annotations

from django.db import models
from django.utils import timezone


class ReplenishmentEvent(models.Model):
    """Immutable audit log of 2-bin Kanban replenishment transitions & cycle times."""

    class EventType(models.TextChoices):
        TRIGGERED = 'TRIGGERED', 'Triggered'
        STOCKOUT_ALERT = 'STOCKOUT_ALERT', 'STAT Stockout Alert'
        PICKING = 'PICKING', 'Pick Started'
        RESTOCKED = 'RESTOCKED', 'Restocked'
        RESET = 'RESET', 'Admin Reset'

    class Source(models.TextChoices):
        BARCODE = 'barcode', 'Barcode Scan'
        UI = 'ui', 'Planogram / Dashboard UI'
        OFFLINE_QUEUE = 'offline_queue', 'Offline Sync Replay'
        ADMIN_OVERRIDE = 'admin_override', 'Admin Override'

    location_pk = models.PositiveIntegerField(
        db_index=True,
        help_text='InvenTree StockLocation PK of the kanban_bin slot',
    )
    bin_name = models.CharField(max_length=150, blank=True, default='')
    rack_pk = models.PositiveIntegerField(null=True, blank=True, db_index=True)
    rack_code = models.CharField(max_length=120, blank=True, default='')
    shelf_index = models.PositiveSmallIntegerField(default=1)
    unit_pk = models.PositiveIntegerField(null=True, blank=True, db_index=True)
    unit_name = models.CharField(max_length=120, blank=True, default='')
    part_pk = models.PositiveIntegerField(null=True, blank=True, db_index=True)
    part_name = models.CharField(max_length=200, blank=True, default='')
    mmis_item_number = models.CharField(max_length=80, blank=True, default='')

    event_type = models.CharField(
        max_length=24,
        choices=EventType.choices,
        db_index=True,
    )
    previous_state = models.CharField(max_length=24, blank=True, default='')
    new_state = models.CharField(max_length=24, blank=True, default='')
    source = models.CharField(
        max_length=24,
        choices=Source.choices,
        default=Source.UI,
    )
    actor_username = models.CharField(max_length=150, blank=True, default='')
    bin_qty = models.PositiveIntegerField(default=0)
    cycle_time_seconds = models.PositiveIntegerField(
        null=True,
        blank=True,
        help_text='Elapsed seconds from initial trigger to confirmed restock',
    )
    batch_code = models.CharField(max_length=100, blank=True, default='')
    expiry_date = models.CharField(max_length=32, blank=True, default='')
    audit_note = models.CharField(max_length=250, blank=True, default='')

    occurred_at = models.DateTimeField(default=timezone.now, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        app_label = 'kanban_planogram'
        ordering = ['-occurred_at', '-id']
        indexes = [
            models.Index(
                fields=['unit_pk', 'occurred_at'],
                name='kp_event_unit_occurred_idx',
            ),
            models.Index(
                fields=['location_pk', 'event_type', 'occurred_at'],
                name='kp_event_loc_type_idx',
            ),
        ]

    def __str__(self) -> str:
        return (
            f'{self.event_type} bin={self.location_pk} '
            f'({self.bin_name or self.part_name}) @ {self.occurred_at.isoformat()}'
        )


class BinTemplate(models.Model):
    """Hospital-standardized physical bin template dimensions (integer mm)."""

    class LayoutMode(models.TextChoices):
        FRONT_BACK_2BIN = 'front_back_2bin', 'Front-to-Back 2-Bin'
        SIDE_BY_SIDE_2BIN = 'side_by_side_2bin', 'Side-by-Side 2-Bin'
        DIVIDED_SINGLE_BIN = 'divided_single_bin', 'Divided Single Bin'

    template_id = models.SlugField(max_length=80, unique=True)
    manufacturer = models.CharField(max_length=100, blank=True, default='')
    material = models.CharField(max_length=50, blank=True, default='clear')
    description = models.CharField(max_length=250)
    width_mm = models.PositiveIntegerField()
    depth_mm = models.PositiveIntegerField()
    height_mm = models.PositiveIntegerField()
    layout_mode = models.CharField(
        max_length=32,
        choices=LayoutMode.choices,
        default=LayoutMode.SIDE_BY_SIDE_2BIN,
    )
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        app_label = 'kanban_planogram'
        ordering = ['template_id']

    def to_catalog_dict(self) -> dict:
        return {
            'template_id': self.template_id,
            'manufacturer': self.manufacturer,
            'material': self.material,
            'description': self.description,
            'width_mm': int(self.width_mm),
            'depth_mm': int(self.depth_mm),
            'height_mm': int(self.height_mm),
            'layout_mode': self.layout_mode,
        }

    def __str__(self) -> str:
        return f'{self.template_id} ({self.width_mm}x{self.depth_mm}x{self.height_mm} mm)'
