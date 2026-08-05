"""Root pytest configuration.

The graph API tests (``backend/tests/api/routes/test_graph.py``) import
``app.api.main``, which reaches ``app.core.config.Settings`` -- and that
refuses to construct without the stack settings (``PROJECT_NAME``,
``POSTGRES_*``, ``FIRST_SUPERUSER*``). Those live in the untracked root
``.env``.

So: if -- and only if -- the settings cannot be constructed at all, supply
throwaway values. A real ``.env`` always wins, because this never overwrites
settings that already resolve. Nothing here touches a database; the graph
API tests hand the router a ``GraphStore`` directly.

**Why this survived stage 5 of task 0042**, which unioned ``.env.example`` and
so looked like it removed the reason this file was written. It did not, and the
reason is worth writing down because it is not obvious: ``Settings`` declares
``env_file="../.env"`` -- a *relative* path, resolved against the working
directory. That is correct from ``backend/``, which is where the app and
``backend/scripts/test.sh`` run. From the repo root it points at the parent of
the repo, so a root-level ``uv run pytest`` does not read the root ``.env`` at
all, however complete that file is. Verified, not assumed.

So the fallback is load-bearing for exactly one case, and it is the case that
matters most: ``uv run pytest`` from the repo root is the documented "is the
repo green" command, and the suite it runs -- the domain core, the kanban
tooling and a read-only graph router -- needs no database and no secrets.
Making the green gate depend on a database's credentials would be a far worse
trade than eight lines of ``setdefault``.

``backend/scripts/test.sh`` loads this file too (pytest's rootdir is the repo
root either way), which is exactly why the fallback is conditional: run from
``backend/`` the ``.env`` resolves, the import succeeds, and nothing here runs.
CI does ``cp .env.example .env`` before that
(``.github/workflows/test-backend.yml``), so real settings always win there.
"""

import os

_PLACEHOLDER_SETTINGS = {
    "PROJECT_NAME": "Ariadne",
    "POSTGRES_SERVER": "localhost",
    "POSTGRES_USER": "postgres",
    "POSTGRES_DB": "app",
    "FIRST_SUPERUSER": "admin@example.com",
    "FIRST_SUPERUSER_PASSWORD": "not-a-real-password",
}


def _ensure_backend_settings() -> None:
    try:
        import app.core.config  # noqa: F401
    except Exception:
        for key, value in _PLACEHOLDER_SETTINGS.items():
            os.environ.setdefault(key, value)


_ensure_backend_settings()
