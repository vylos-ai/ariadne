"""Alembic schema versioning for the SQLite graph store.

Why a migration tool at all, for two tables: before this existed, an old ``.db``
file met ``CREATE TABLE IF NOT EXISTS`` and was silently left on the old shape.
That is the quiet kind of breakage that surfaces as corrupt data much later.
Opening a store now checks the file's revision and refuses to touch anything on
a mismatch, naming the upgrade command instead.

``.db`` files written before this module existed have no ``alembic_version``
table. They are recognised by their tables and stamped at the baseline revision
by ``upgrade()``, so upgrading is the only step an existing user needs.
"""

from __future__ import annotations

from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, create_engine, inspect

_SCRIPT_LOCATION = Path(__file__).parent / "alembic"

#: Revision that matches the schema the pre-Alembic stdlib ``sqlite3``
#: implementation created.
BASELINE_REVISION = "8f0a1c2d3e4b"


class SchemaOutOfDateError(RuntimeError):
    """A graph store's schema is older than the code trying to open it."""


def _config(path: str | Path | None = None) -> Config:
    config = Config()
    config.set_main_option("script_location", str(_SCRIPT_LOCATION))
    if path is not None:
        config.set_main_option("sqlalchemy.url", database_url(path))
    return config


def database_url(path: str | Path) -> str:
    return f"sqlite:///{Path(path)}"


def head_revision() -> str:
    """The revision this build of Ariadne expects a store to be at."""
    return ScriptDirectory.from_config(_config()).get_current_head()


def current_revision(connection: Connection) -> str | None:
    return MigrationContext.configure(connection).get_current_revision()


def upgrade(path: str | Path) -> None:
    """Migrate the store at ``path`` up to the head revision.

    A no-op if it is already there. A pre-Alembic file is stamped at the
    baseline first, so its existing rows are migrated rather than recreated.
    """
    config = _config(path)
    if _is_pre_alembic(path):
        command.stamp(config, BASELINE_REVISION)
    command.upgrade(config, "head")


def ensure_current(connection: Connection, path: str | Path) -> None:
    """Raise unless the connected store is at the head revision."""
    current = current_revision(connection)
    head = head_revision()
    if current == head:
        return
    raise SchemaOutOfDateError(
        f"graph store {path} is at schema revision "
        f"{current or 'none (written before schema versioning existed)'}, "
        f"but this build of Ariadne expects {head}. "
        f"Upgrade it with: ariadne upgrade {path}"
    )


def is_empty(path: str | Path) -> bool:
    """True if ``path`` holds no tables yet -- a store that is about to exist."""
    if not Path(path).exists():
        return True
    engine = create_engine(database_url(path))
    try:
        return not inspect(engine).get_table_names()
    finally:
        engine.dispose()


def _is_pre_alembic(path: str | Path) -> bool:
    engine = create_engine(database_url(path))
    try:
        tables = set(inspect(engine).get_table_names())
    finally:
        engine.dispose()
    return bool(tables) and "alembic_version" not in tables
