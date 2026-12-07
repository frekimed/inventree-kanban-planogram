"""Django AppConfig for the Kanban Planogram InvenTree plugin."""

from django.apps import AppConfig


class KanbanPlanogramConfig(AppConfig):
    """App configuration registered when InvenTree AppMixin is enabled."""

    default_auto_field = 'django.db.models.BigAutoField'
    name = 'kanban_planogram'
    verbose_name = 'Kanban Planogram'
