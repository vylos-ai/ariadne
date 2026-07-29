"""Schema-version handling for the SQLite-backed store.

Covers the case that actually protects users: a ``.db`` file written by the
pre-Alembic stdlib ``sqlite3`` implementation must upgrade cleanly, and a file
older than the code must refuse to open rather than being written to against a
mismatched shape.
"""

import json
import sqlite3

import pytest

from ariadne import migrations
from ariadne.cli import main
from ariadne.schema import Edge, EdgeType, Node, NodeType
from ariadne.sqlite_store import SqliteGraphStore

# Verbatim copy of the schema the stdlib sqlite3 implementation created, so the
# fixture stays a record of what is actually on users' disks even as the live
# schema moves on.
_LEGACY_SCHEMA = """
CREATE TABLE IF NOT EXISTS nodes(
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    properties TEXT NOT NULL,
    evidence_ids TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS edges(
    type TEXT NOT NULL,
    source TEXT NOT NULL REFERENCES nodes(id),
    target TEXT NOT NULL REFERENCES nodes(id),
    evidence_ids TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS edges_source ON edges(source);
CREATE INDEX IF NOT EXISTS edges_target ON edges(target);
CREATE INDEX IF NOT EXISTS nodes_type ON nodes(type);
"""


def _write_legacy_db(path):
    """Write a ``.db`` exactly as the pre-Alembic implementation would have."""
    conn = sqlite3.connect(path)
    conn.executescript(_LEGACY_SCHEMA)
    conn.execute(
        "INSERT INTO nodes(id, type, properties, evidence_ids) VALUES (?, ?, ?, ?)",
        ("step-1", "ProcessStep", json.dumps({"name": "Receive return"}), "[]"),
    )
    conn.execute(
        "INSERT INTO nodes(id, type, properties, evidence_ids) VALUES (?, ?, ?, ?)",
        ("role-1", "Role", json.dumps({"name": "Warehouse Clerk"}), "[]"),
    )
    conn.execute(
        "INSERT INTO edges(type, source, target, evidence_ids) VALUES (?, ?, ?, ?)",
        ("owned_by", "step-1", "role-1", json.dumps(["evidence-1"])),
    )
    conn.commit()
    conn.close()


def _revision(path) -> str | None:
    conn = sqlite3.connect(path)
    try:
        row = conn.execute("SELECT version_num FROM alembic_version").fetchone()
    except sqlite3.OperationalError:
        return None
    finally:
        conn.close()
    return None if row is None else row[0]


def test_fresh_store_is_stamped_at_head(tmp_path):
    path = tmp_path / "graph.db"
    store = SqliteGraphStore(path)
    store.close()

    assert _revision(path) == migrations.head_revision()


def test_legacy_db_refuses_to_open_and_names_the_upgrade_command(tmp_path):
    path = tmp_path / "legacy.db"
    _write_legacy_db(path)

    with pytest.raises(migrations.SchemaOutOfDateError) as excinfo:
        SqliteGraphStore(path)

    assert "ariadne upgrade" in str(excinfo.value)
    assert str(path) in str(excinfo.value)


def test_legacy_db_upgrades_cleanly_and_keeps_its_data(tmp_path):
    path = tmp_path / "legacy.db"
    _write_legacy_db(path)

    migrations.upgrade(path)

    assert _revision(path) == migrations.head_revision()
    store = SqliteGraphStore(path)
    assert store.get_node("step-1") == Node(
        id="step-1", type=NodeType.PROCESS_STEP, properties={"name": "Receive return"}
    )
    assert store.neighbors("step-1") == [
        Edge(
            type=EdgeType.OWNED_BY,
            source="step-1",
            target="role-1",
            evidence_ids=["evidence-1"],
        )
    ]
    store.close()


def test_db_at_an_unknown_older_revision_refuses_to_open(tmp_path):
    path = tmp_path / "graph.db"
    SqliteGraphStore(path).close()
    conn = sqlite3.connect(path)
    conn.execute("UPDATE alembic_version SET version_num = 'deadbeef'")
    conn.commit()
    conn.close()

    with pytest.raises(migrations.SchemaOutOfDateError, match="ariadne upgrade"):
        SqliteGraphStore(path)


def test_upgrade_is_idempotent_on_an_up_to_date_db(tmp_path):
    path = tmp_path / "graph.db"
    store = SqliteGraphStore(path)
    store.add_node(Node(id="step-1", type=NodeType.PROCESS_STEP, properties={}))
    store.close()

    migrations.upgrade(path)

    store = SqliteGraphStore(path)
    assert store.get_node("step-1") is not None
    store.close()


def test_cli_upgrade_command_upgrades_a_legacy_db(tmp_path, capsys):
    path = tmp_path / "legacy.db"
    _write_legacy_db(path)

    assert main(["upgrade", str(path)]) == 0
    assert _revision(path) == migrations.head_revision()

    store = SqliteGraphStore(path)
    assert store.get_node("step-1") is not None
    store.close()


def test_cli_upgrade_rejects_a_non_sqlite_path(tmp_path):
    path = tmp_path / "graph.json"
    path.write_text("{}")

    assert main(["upgrade", str(path)]) == 1
