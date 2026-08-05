"""Shared wiring for tests that need a live Neo4j server.

Neo4j is a *shared* server, not a per-test temp file, so every test that
touches it has to start from a clean graph itself -- ``connected_store()``
clears before handing the store over. Without that, one test's nodes leak
into the next and the failure looks like flakiness rather than the
cross-contamination it is.

Connection details come from the environment (``NEO4J_URI``/``NEO4J_USER``/
``NEO4J_PASSWORD``), never from committed config, exactly as
``Neo4jGraphStore`` reads them in production.

**Skipping is deliberately loud, and CI must not skip.** A backend whose
conformance suite silently skips is not a tested backend. Locally, a missing
server skips with a message that says how to start one; setting
``ARIADNE_REQUIRE_NEO4J=1`` (which the CI workflow does) turns that same
condition into a hard failure.
"""

from __future__ import annotations

import os

import pytest
from neo4j import GraphDatabase
from neo4j.exceptions import DriverError, Neo4jError

from app.ariadne.neo4j_store import Neo4jGraphStore, env_auth

DEFAULT_TEST_URI = "bolt://localhost:7687"


def uri_from_env() -> str:
    return os.environ.get("NEO4J_URI", DEFAULT_TEST_URI)


def _unavailable(error: Exception) -> None:
    message = (
        f"no Neo4j server at {uri_from_env()} ({type(error).__name__}: {error}). "
        "Start one with `docker compose up -d neo4j` and export NEO4J_USER / "
        "NEO4J_PASSWORD, or set NEO4J_URI to point elsewhere."
    )
    if os.environ.get("ARIADNE_REQUIRE_NEO4J"):
        pytest.fail(
            f"ARIADNE_REQUIRE_NEO4J is set, so these tests may not skip: {message}"
        )
    pytest.skip(message)


#: Probe result, cached for the whole session. The driver's default connect
#: timeout is 30s, so probing per test would turn "no server" from a fast skip
#: into a multi-minute hang -- the worst possible failure mode for a suite
#: whose whole point is to run fast locally.
_UNPROBED = object()
_probe: Exception | None | object = _UNPROBED


def _probe_server() -> Exception | None:
    global _probe
    if _probe is _UNPROBED:
        driver = GraphDatabase.driver(
            uri_from_env(),
            auth=env_auth(),
            connection_timeout=5,
            connection_acquisition_timeout=5,
            max_transaction_retry_time=5,
        )
        try:
            driver.verify_connectivity()
            _probe = None
        except (Neo4jError, DriverError, OSError) as error:
            # Deliberately narrow: anything else is a bug in the store, and a
            # bug that reports itself as "no server available" is a bug that
            # hides.
            _probe = error
        finally:
            driver.close()
    return _probe  # type: ignore[return-value]


def require_server() -> None:
    """Skip (or, under ``ARIADNE_REQUIRE_NEO4J``, fail) unless a server answers."""
    error = _probe_server()
    if error is not None:
        _unavailable(error)


def connected_store() -> Neo4jGraphStore:
    """An empty, connected ``Neo4jGraphStore``, or skip/fail if there is none."""
    require_server()
    store = Neo4jGraphStore(uri_from_env())
    store.clear()
    return store
