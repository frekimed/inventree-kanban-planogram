"""Initial migration for ReplenishmentEvent audit log and BinTemplate models."""

from __future__ import annotations

import django.utils.timezone
from django.db import migrations, models


class Migration(migrations.Migration):
    initial = True

    dependencies: list[tuple[str, str]] = []

    operations = [
        migrations.CreateModel(
            name='BinTemplate',
            fields=[
                (
                    'id',
                    models.BigAutoField(
                        auto_created=True,
                        primary_key=True,
                        serialize=False,
                        verbose_name='ID',
                    ),
                ),
                ('template_id', models.SlugField(max_length=80, unique=True)),
                (
                    'manufacturer',
                    models.CharField(blank=True, default='', max_length=100),
                ),
                (
                    'material',
                    models.CharField(blank=True, default='clear', max_length=50),
                ),
                ('description', models.CharField(max_length=250)),
                ('width_mm', models.PositiveIntegerField()),
                ('depth_mm', models.PositiveIntegerField()),
                ('height_mm', models.PositiveIntegerField()),
                (
                    'layout_mode',
                    models.CharField(
                        choices=[
                            ('front_back_2bin', 'Front-to-Back 2-Bin'),
                            ('side_by_side_2bin', 'Side-by-Side 2-Bin'),
                            ('divided_single_bin', 'Divided Single Bin'),
                        ],
                        default='side_by_side_2bin',
                        max_length=32,
                    ),
                ),
                ('is_active', models.BooleanField(default=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('updated_at', models.DateTimeField(auto_now=True)),
            ],
            options={
                'ordering': ['template_id'],
            },
        ),
        migrations.CreateModel(
            name='ReplenishmentEvent',
            fields=[
                (
                    'id',
                    models.BigAutoField(
                        auto_created=True,
                        primary_key=True,
                        serialize=False,
                        verbose_name='ID',
                    ),
                ),
                (
                    'location_pk',
                    models.PositiveIntegerField(
                        db_index=True,
                        help_text='InvenTree StockLocation PK of the kanban_bin slot',
                    ),
                ),
                (
                    'bin_name',
                    models.CharField(blank=True, default='', max_length=150),
                ),
                (
                    'rack_pk',
                    models.PositiveIntegerField(blank=True, db_index=True, null=True),
                ),
                (
                    'rack_code',
                    models.CharField(blank=True, default='', max_length=120),
                ),
                ('shelf_index', models.PositiveSmallIntegerField(default=1)),
                (
                    'unit_pk',
                    models.PositiveIntegerField(blank=True, db_index=True, null=True),
                ),
                (
                    'unit_name',
                    models.CharField(blank=True, default='', max_length=120),
                ),
                (
                    'part_pk',
                    models.PositiveIntegerField(blank=True, db_index=True, null=True),
                ),
                (
                    'part_name',
                    models.CharField(blank=True, default='', max_length=200),
                ),
                (
                    'mmis_item_number',
                    models.CharField(blank=True, default='', max_length=80),
                ),
                (
                    'event_type',
                    models.CharField(
                        choices=[
                            ('TRIGGERED', 'Triggered'),
                            ('STOCKOUT_ALERT', 'STAT Stockout Alert'),
                            ('PICKING', 'Pick Started'),
                            ('RESTOCKED', 'Restocked'),
                            ('RESET', 'Admin Reset'),
                        ],
                        db_index=True,
                        max_length=24,
                    ),
                ),
                (
                    'previous_state',
                    models.CharField(blank=True, default='', max_length=24),
                ),
                (
                    'new_state',
                    models.CharField(blank=True, default='', max_length=24),
                ),
                (
                    'source',
                    models.CharField(
                        choices=[
                            ('barcode', 'Barcode Scan'),
                            ('ui', 'Planogram / Dashboard UI'),
                            ('offline_queue', 'Offline Sync Replay'),
                            ('admin_override', 'Admin Override'),
                        ],
                        default='ui',
                        max_length=24,
                    ),
                ),
                (
                    'actor_username',
                    models.CharField(blank=True, default='', max_length=150),
                ),
                ('bin_qty', models.PositiveIntegerField(default=0)),
                (
                    'cycle_time_seconds',
                    models.PositiveIntegerField(
                        blank=True,
                        help_text='Elapsed seconds from initial trigger to confirmed restock',
                        null=True,
                    ),
                ),
                (
                    'batch_code',
                    models.CharField(blank=True, default='', max_length=100),
                ),
                (
                    'expiry_date',
                    models.CharField(blank=True, default='', max_length=32),
                ),
                (
                    'audit_note',
                    models.CharField(blank=True, default='', max_length=250),
                ),
                (
                    'occurred_at',
                    models.DateTimeField(
                        db_index=True, default=django.utils.timezone.now
                    ),
                ),
                ('created_at', models.DateTimeField(auto_now_add=True)),
            ],
            options={
                'ordering': ['-occurred_at', '-id'],
            },
        ),
        migrations.AddIndex(
            model_name='replenishmentevent',
            index=models.Index(
                fields=['unit_pk', 'occurred_at'],
                name='kp_event_unit_occurred_idx',
            ),
        ),
        migrations.AddIndex(
            model_name='replenishmentevent',
            index=models.Index(
                fields=['location_pk', 'event_type', 'occurred_at'],
                name='kp_event_loc_type_idx',
            ),
        ),
    ]
