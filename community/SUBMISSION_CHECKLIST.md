# InvenTree Community Plugin Submission Checklist (`v0.1.0`)

Everything needed to publish `inventree-kanban-planogram` to PyPI and list it on [plugins.inventree.org](https://plugins.inventree.org) under GitHub handle **`frekimed`** is pre-built in this repository.

---

## Step 1: Push the Repository to GitHub

```bash
cd /home/cody/Projects/wire-rack_kanban
git init -b main
git add .
git commit -m "Initial v0.1.0 release of inventree-kanban-planogram"
gh repo create frekimed/inventree-kanban-planogram --public --source=. --remote=origin --push
```

> Confirm that GitHub Actions **CI Checks** (`.github/workflows/ci.yaml`) passes green on `main`.

---

## Step 2: Publish `v0.1.0` to PyPI

### Option A — Automated Trusted Publishing (Recommended)
1. Create an account (or sign in) at [pypi.org](https://pypi.org) → **Publishing** → **Add a new pending publisher**:
   - **PyPI Project Name:** `inventree-kanban-planogram`
   - **Owner:** `frekimed`
   - **Repository name:** `inventree-kanban-planogram`
   - **Workflow name:** `release.yaml`
   - **Environment name:** `pypi`
2. On GitHub, create a Release tagged **`v0.1.0`** (with release notes from `CHANGELOG.md`) and click **Publish release**.
3. `.github/workflows/release.yaml` will build the frontend, run all tests, verify the wheel, and publish `inventree-kanban-planogram==0.1.0` to PyPI automatically.

### Option B — Manual Upload of the Pre-Built `dist/` Package
```bash
pip install twine
twine check dist/*
twine upload dist/*
```

---

## Step 3: Submit to the Official InvenTree Plugin Directory (`plugins.inventree.org`)

1. Fork [`inventree/inventree-website`](https://github.com/inventree/inventree-website) on GitHub and clone your fork.
2. Copy the two ready-made files from `community/` into your fork:
   - `community/frekimed.yml` → `publishers/frekimed.yml`
   - `community/inventree-kanban-planogram.md` → `docs/plugins/inventree-kanban-planogram.md`
3. Commit on a branch (e.g. `plugin/inventree-kanban-planogram`) and open a Pull Request against `inventree/inventree-website` titled:
   ```text
   [REPO] Add plugin inventree-kanban-planogram
   ```
4. Once merged, your plugin will be live on [plugins.inventree.org](https://plugins.inventree.org) and installable in one click via InvenTree's Admin Center Plugin Manager!
