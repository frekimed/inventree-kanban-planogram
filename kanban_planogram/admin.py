"""Django Admin registrations for Kanban Planogram audit events and bin templates."""

from django.contrib import admin

from .models import BinTemplate, ReplenishmentEvent


@admin.register(ReplenishmentEvent)
class ReplenishmentEventAdmin(admin.ModelAdmin):
    """Read-only immutable audit log in Django Admin."""

    list_display = (
        'occurred_at',
        'event_type',
        'unit_name',
        'rack_code',
        'bin_name',
        'part_name',
        'bin_qty',
        'cycle_time_seconds',
        'actor_username',
        'source',
    )
    list_filter = ('event_type', 'source', 'unit_name')
    search_fields = (
        'bin_name',
        'rack_code',
        'part_name',
        'mmis_item_number',
        'actor_username',
    )
    readonly_fields = [f.name for f in ReplenishmentEvent._meta.fields]

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(BinTemplate)
class BinTemplateAdmin(admin.ModelAdmin):
    """Manage standardized hospital supply bin templates."""

    list_display = (
        'template_id',
        'manufacturer',
        'material',
        'width_mm',
        'depth_mm',
        'height_mm',
        'layout_mode',
        'is_active',
    )
    list_filter = ('manufacturer', 'material', 'layout_mode', 'is_active')
    search_fields = ('template_id', 'manufacturer', 'description')
