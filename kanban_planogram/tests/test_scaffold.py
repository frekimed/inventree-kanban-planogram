"""Phase 0 scaffold verification tests for kanban_planogram."""

import ast
import importlib.util
from pathlib import Path

PACKAGE_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = PACKAGE_ROOT.parent


def test_plugin_version_constant():
    """PLUGIN_VERSION is defined as a non-empty semantic version string."""
    init_path = PACKAGE_ROOT / '__init__.py'
    source = init_path.read_text(encoding='utf-8')
    namespace: dict = {}
    exec(compile(source, str(init_path), 'exec'), namespace)
    version = namespace['PLUGIN_VERSION']
    assert isinstance(version, str)
    assert len(version.split('.')) >= 3


def test_core_plugin_structure_and_mixins():
    """KanbanPlanogramPlugin declares all required InvenTree mixins and settings."""
    core_path = PACKAGE_ROOT / 'core.py'
    tree = ast.parse(core_path.read_text(encoding='utf-8'))

    plugin_cls = next(
        (
            node
            for node in tree.body
            if isinstance(node, ast.ClassDef) and node.name == 'KanbanPlanogramPlugin'
        ),
        None,
    )
    assert plugin_cls is not None, 'KanbanPlanogramPlugin class not found in core.py'

    base_names = {
        base.id for base in plugin_cls.bases if isinstance(base, ast.Name)
    }
    expected_bases = {
        'InvenTreePlugin',
        'UserInterfaceMixin',
        'SettingsMixin',
        'UrlsMixin',
        'BarcodeMixin',
    }
    assert expected_bases.issubset(base_names)

    method_names = {
        node.name
        for node in plugin_cls.body
        if isinstance(node, ast.FunctionDef)
    }
    assert {'setup_urls', 'scan', 'get_ui_panels', 'get_ui_dashboard_items'}.issubset(
        method_names
    )


def test_kanban_barcode_regex_pattern():
    """KANBAN:<pk> regex accepts valid bin barcodes and rejects unrelated strings."""
    core_source = (PACKAGE_ROOT / 'core.py').read_text(encoding='utf-8')
    assert "KANBAN_BARCODE_RE = re.compile(r'^KANBAN:(\\d+)$', re.IGNORECASE)" in core_source

    import re

    pattern = re.compile(r'^KANBAN:(\d+)$', re.IGNORECASE)
    assert pattern.match('KANBAN:101').group(1) == '101'
    assert pattern.match('kanban:42').group(1) == '42'
    assert pattern.match('KANBAN:abc') is None
    assert pattern.match('PART:101') is None


def test_pyproject_entrypoint_matches_plugin_class():
    """pyproject.toml registers the inventree_plugins entrypoint accurately."""
    pyproject = (REPO_ROOT / 'pyproject.toml').read_text(encoding='utf-8')
    assert 'name = "inventree-kanban-planogram"' in pyproject
    assert (
        'KanbanPlanogramPlugin = "kanban_planogram.core:KanbanPlanogramPlugin"'
        in pyproject
    )


def test_zero_phi_guardrail_in_source():
    """Ensure no PHI-related identifiers appear in plugin backend source code."""
    forbidden_terms = {'patient_name', 'mrn', 'encounter_id', 'date_of_birth', 'ssn'}
    for py_file in PACKAGE_ROOT.rglob('*.py'):
        if 'tests' in py_file.parts:
            continue
        content = py_file.read_text(encoding='utf-8').lower()
        for term in forbidden_terms:
            assert term not in content, f'Forbidden PHI term {term!r} found in {py_file}'


def test_module_spec_discoverable():
    """Package spec resolves cleanly."""
    spec = importlib.util.find_spec('kanban_planogram')
    assert spec is not None
