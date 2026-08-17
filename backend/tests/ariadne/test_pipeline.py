"""Tests for the extraction pipeline: source doc -> evidence-grounded graph."""

import json
from pathlib import Path

import pytest

from app.ariadne.extraction import FakeExtractionProvider
from app.ariadne.graph_store import InMemoryGraphStore, load_graph
from app.ariadne.pipeline import run_extraction_pipeline
from app.ariadne.resolution import resolve
from app.ariadne.schema import EdgeType, NodeType
from app.ariadne.validation import validate
from tests.neo4j_fixtures import connected_store, uri_from_env

SOURCE_TEXT = "We receive the returned order and log it in the system."


def _write_source(tmp_path: Path, text: str = SOURCE_TEXT) -> Path:
    source = tmp_path / "transcript.txt"
    source.write_text(text)
    return source


def test_source_document_becomes_evidence_node(tmp_path):
    source = _write_source(tmp_path)
    output_dir = tmp_path / "out"

    store = run_extraction_pipeline(source, output_dir, FakeExtractionProvider()).store

    evidence_nodes = store.by_type(NodeType.EVIDENCE)
    source_evidence = [
        n for n in evidence_nodes if n.properties.get("source") == str(source)
    ]
    assert len(source_evidence) == 1
    assert source_evidence[0].properties["text"] == SOURCE_TEXT


def test_every_extracted_edge_references_source_evidence(tmp_path):
    source = _write_source(tmp_path)
    output_dir = tmp_path / "out"

    store = run_extraction_pipeline(source, output_dir, FakeExtractionProvider()).store

    evidence_id = [
        n.id
        for n in store.by_type(NodeType.EVIDENCE)
        if n.properties.get("source") == str(source)
    ][0]

    all_edges = []
    for node_type in NodeType:
        for node in store.by_type(node_type):
            all_edges.extend(store.neighbors(node.id))
    # dedup by identity via source/target/type since neighbors returns dupes across both endpoints
    seen = set()
    unique_edges = []
    for edge in all_edges:
        key = (edge.type, edge.source, edge.target)
        if key not in seen:
            seen.add(key)
            unique_edges.append(edge)

    assert unique_edges  # sanity: the fake provider's canned payload has edges
    for edge in unique_edges:
        assert evidence_id in edge.evidence_ids


def test_writes_graph_json_and_vault_directory(tmp_path):
    source = _write_source(tmp_path)
    output_dir = tmp_path / "out"

    run_extraction_pipeline(source, output_dir, FakeExtractionProvider())

    graph_path = output_dir / "graph.json"
    vault_dir = output_dir / "vault"
    assert graph_path.exists()
    assert vault_dir.is_dir()
    assert list(vault_dir.glob("*.md"))


def test_output_graph_loads_and_passes_provenance_checks(tmp_path):
    source = _write_source(tmp_path)
    output_dir = tmp_path / "out"

    run_extraction_pipeline(source, output_dir, FakeExtractionProvider())

    loaded = InMemoryGraphStore()
    load_graph(loaded, output_dir / "graph.json")

    for edge_type in EdgeType:
        for edge in loaded.by_type(edge_type):
            if edge_type != EdgeType.EVIDENCED_BY:
                assert edge.evidence_ids


def test_pipeline_is_deterministic_given_identical_provider_output(tmp_path):
    source = _write_source(tmp_path)
    out_a = tmp_path / "out_a"
    out_b = tmp_path / "out_b"

    run_extraction_pipeline(source, out_a, FakeExtractionProvider())
    run_extraction_pipeline(source, out_b, FakeExtractionProvider())

    assert (out_a / "graph.json").read_text() == (out_b / "graph.json").read_text()

    vault_a_files = sorted(p.name for p in (out_a / "vault").glob("*.md"))
    vault_b_files = sorted(p.name for p in (out_b / "vault").glob("*.md"))
    assert vault_a_files == vault_b_files
    for name in vault_a_files:
        assert (out_a / "vault" / name).read_text() == (
            out_b / "vault" / name
        ).read_text()


def test_custom_payload_is_respected(tmp_path):
    source = _write_source(tmp_path, "Custom source text about invoices.")
    output_dir = tmp_path / "out"
    payload = {
        "nodes": [
            {
                "id": "quote-1",
                "type": "Evidence",
                "properties": {"text": "AP approves the invoice"},
                "evidence_ids": [],
            },
            {
                "id": "step-invoice",
                "type": "Step",
                "properties": {"name": "Approve invoice"},
                "evidence_ids": ["quote-1"],
            },
            {
                "id": "role-ap",
                "type": "Role",
                "properties": {"name": "Accounts Payable"},
                "evidence_ids": ["quote-1"],
            },
        ],
        "edges": [
            {
                "type": "performed_by",
                "source": "step-invoice",
                "target": "role-ap",
                "evidence_ids": ["quote-1"],
            }
        ],
    }

    store = run_extraction_pipeline(
        source, output_dir, FakeExtractionProvider(payload)
    ).store

    performed_by_edges = store.by_type(EdgeType.PERFORMED_BY)
    assert len(performed_by_edges) == 1
    # "quote-1" is namespaced per-source, so only its suffix survives verbatim
    provider_evidence_ids = [
        e for e in performed_by_edges[0].evidence_ids if e.endswith("quote-1")
    ]
    assert len(provider_evidence_ids) == 1  # provider's own evidence kept
    assert len(performed_by_edges[0].evidence_ids) == 2  # + source evidence wired in


def test_multiple_sources_each_get_own_evidence_node(tmp_path):
    source_a = tmp_path / "a.txt"
    source_a.write_text("Source A text about returns.")
    source_b = tmp_path / "b.txt"
    source_b.write_text("Source B text about invoices.")
    output_dir = tmp_path / "out"

    store = run_extraction_pipeline(
        [source_a, source_b], output_dir, FakeExtractionProvider()
    ).store

    evidence_nodes = store.by_type(NodeType.EVIDENCE)
    source_evidence = [
        n
        for n in evidence_nodes
        if n.properties.get("source") in {str(source_a), str(source_b)}
    ]
    assert len(source_evidence) == 2


def test_duplicate_node_ids_across_sources_do_not_collide(tmp_path):
    source_a = tmp_path / "a.txt"
    source_a.write_text("Source A text.")
    source_b = tmp_path / "b.txt"
    source_b.write_text("Source B different text.")
    output_dir = tmp_path / "out"

    def _payload(name):
        return {
            "nodes": [
                {
                    "id": "ev-1",
                    "type": "Evidence",
                    "properties": {"text": name},
                },
                {
                    "id": "role-support",
                    "type": "Role",
                    "properties": {"name": name},
                    "evidence_ids": ["ev-1"],
                },
            ],
            "edges": [
                {
                    "type": "evidenced_by",
                    "source": "role-support",
                    "target": "ev-1",
                    "evidence_ids": [],
                }
            ],
        }

    class _SequentialProvider:
        def __init__(self, payloads):
            self._payloads = list(payloads)
            self._calls = 0

        def extract(self, text):
            payload = self._payloads[self._calls]
            self._calls += 1
            return FakeExtractionProvider(payload).extract(text)

    provider = _SequentialProvider(
        [_payload("Support (from A)"), _payload("Support (from B)")]
    )

    store = run_extraction_pipeline([source_a, source_b], output_dir, provider).store

    role_nodes = [
        n
        for n in store.by_type(NodeType.ROLE)
        if n.properties.get("name", "").startswith("Support")
    ]
    assert len(role_nodes) == 2
    ids = {n.id for n in role_nodes}
    assert len(ids) == 2  # distinct namespaced ids, no collision


def test_merged_multi_source_graph_passes_validation(tmp_path):
    source_a = tmp_path / "a.txt"
    source_a.write_text("Source A text.")
    source_b = tmp_path / "b.txt"
    source_b.write_text("Source B different text.")
    output_dir = tmp_path / "out"

    store = run_extraction_pipeline(
        [source_a, source_b], output_dir, FakeExtractionProvider()
    ).store

    violations = validate(store)
    assert violations == []


# --- batch ingestion: shape independence, idempotency, resumption (0036) ---


class _RecordingProvider:
    """Fake provider that records the texts it saw and can fail on demand."""

    def __init__(self, fail_on: str | None = None) -> None:
        self.seen: list[str] = []
        self._fail_on = fail_on

    def extract(self, text):
        self.seen.append(text)
        if self._fail_on is not None and self._fail_on in text:
            raise RuntimeError("provider exploded")
        return FakeExtractionProvider().extract(text)


def _write_corpus(tmp_path: Path, count: int = 3) -> list[Path]:
    paths = []
    for index in range(count):
        path = tmp_path / f"doc{index}.txt"
        path.write_text(f"Document {index} about returns.")
        paths.append(path)
    return paths


def _graph_signature(graph_path: Path):
    data = json.loads(Path(graph_path).read_text())
    nodes = sorted(
        (n["id"], n["type"], json.dumps(n["properties"], sort_keys=True))
        for n in data["nodes"]
    )
    edges = sorted(
        (e["type"], e["source"], e["target"], tuple(sorted(e["evidence_ids"])))
        for e in data["edges"]
    )
    return nodes, edges


def test_batch_shape_does_not_change_the_graph(tmp_path):
    sources = _write_corpus(tmp_path)

    one_run = tmp_path / "one"
    run_extraction_pipeline(sources, one_run, _RecordingProvider())

    two_runs = tmp_path / "two"
    run_extraction_pipeline(sources[:2], two_runs, _RecordingProvider())
    run_extraction_pipeline(sources[2:], two_runs, _RecordingProvider())

    one_at_a_time = tmp_path / "single"
    for source in sources:
        run_extraction_pipeline(source, one_at_a_time, _RecordingProvider())

    assert _graph_signature(one_run / "graph.json") == _graph_signature(
        two_runs / "graph.json"
    )
    assert _graph_signature(one_run / "graph.json") == _graph_signature(
        one_at_a_time / "graph.json"
    )


def test_ids_are_namespaced_even_for_a_single_source(tmp_path):
    source = _write_source(tmp_path)
    output_dir = tmp_path / "out"

    store = run_extraction_pipeline(source, output_dir, FakeExtractionProvider()).store

    steps = store.by_type(NodeType.STEP)
    assert steps
    # the provider emitted "step-1"; the stored id carries the source digest
    assert all(step.id.endswith("-step-1") and step.id != "step-1" for step in steps)


def test_already_ingested_document_is_skipped(tmp_path):
    source = _write_source(tmp_path)
    output_dir = tmp_path / "out"
    provider = _RecordingProvider()

    first = run_extraction_pipeline(source, output_dir, provider)
    second = run_extraction_pipeline(source, output_dir, provider)

    assert [Path(p) for p in first.ingested] == [source]
    assert first.skipped == []
    assert second.ingested == []
    assert [Path(p) for p in second.skipped] == [source]
    assert len(provider.seen) == 1  # the provider was not called twice


def test_renamed_file_with_identical_content_is_skipped(tmp_path):
    source = _write_source(tmp_path)
    output_dir = tmp_path / "out"
    provider = _RecordingProvider()
    run_extraction_pipeline(source, output_dir, provider)

    renamed = tmp_path / "renamed.txt"
    renamed.write_text(SOURCE_TEXT)
    result = run_extraction_pipeline(renamed, output_dir, provider)

    assert [Path(p) for p in result.skipped] == [renamed]
    assert len(provider.seen) == 1


def test_edited_file_is_ingested_again(tmp_path):
    source = _write_source(tmp_path)
    output_dir = tmp_path / "out"
    provider = _RecordingProvider()
    run_extraction_pipeline(source, output_dir, provider)

    source.write_text(SOURCE_TEXT + " Then we refund the customer.")
    result = run_extraction_pipeline(source, output_dir, provider)

    assert [Path(p) for p in result.ingested] == [source]
    assert len(provider.seen) == 2


def test_one_failing_document_does_not_abort_the_batch(tmp_path):
    sources = _write_corpus(tmp_path)
    output_dir = tmp_path / "out"

    result = run_extraction_pipeline(
        sources, output_dir, _RecordingProvider(fail_on="Document 1")
    )

    assert [Path(p) for p in result.ingested] == [sources[0], sources[2]]
    assert [Path(p) for p, _ in result.failed] == [sources[1]]
    assert "provider exploded" in result.failed[0][1]


def test_documents_are_committed_as_they_complete(tmp_path):
    sources = _write_corpus(tmp_path)
    output_dir = tmp_path / "out"

    run_extraction_pipeline(
        sources, output_dir, _RecordingProvider(fail_on="Document 2")
    )

    # docs 0 and 1 are on disk even though doc 2 blew up
    graph = json.loads((output_dir / "graph.json").read_text())
    ingested_sources = {
        n["properties"]["source"]
        for n in graph["nodes"]
        if n["type"] == "Evidence" and "source" in n["properties"]
    }
    assert ingested_sources == {str(sources[0]), str(sources[1])}


def test_an_interrupted_batch_resumes_without_redoing_finished_documents(tmp_path):
    sources = _write_corpus(tmp_path)
    output_dir = tmp_path / "out"

    crashing = _RecordingProvider(fail_on="Document 2")
    run_extraction_pipeline(sources, output_dir, crashing)

    resumed = _RecordingProvider()
    result = run_extraction_pipeline(sources, output_dir, resumed)

    assert [Path(p) for p in result.ingested] == [sources[2]]
    assert [Path(p) for p in result.skipped] == [sources[0], sources[1]]
    assert len(resumed.seen) == 1

    complete = tmp_path / "complete"
    run_extraction_pipeline(sources, complete, _RecordingProvider())
    assert _graph_signature(output_dir / "graph.json") == _graph_signature(
        complete / "graph.json"
    )


def test_a_partially_ingested_graph_is_not_reported_as_corrupt(tmp_path):
    sources = _write_corpus(tmp_path)
    output_dir = tmp_path / "out"

    result = run_extraction_pipeline(
        sources, output_dir, _RecordingProvider(fail_on="Document 1")
    )

    assert result.failed
    assert validate(result.store) == []


def test_dry_run_reports_counts_without_calling_the_provider(tmp_path):
    sources = _write_corpus(tmp_path)
    output_dir = tmp_path / "out"
    provider = _RecordingProvider()
    run_extraction_pipeline(sources[:1], output_dir, provider)

    result = run_extraction_pipeline(sources, output_dir, provider, dry_run=True)

    assert [Path(p) for p in result.ingested] == [sources[1], sources[2]]
    assert [Path(p) for p in result.skipped] == [sources[0]]
    assert len(provider.seen) == 1  # only the real first run called out


def test_dry_run_does_not_change_the_graph(tmp_path):
    sources = _write_corpus(tmp_path)
    output_dir = tmp_path / "out"

    run_extraction_pipeline(sources, output_dir, _RecordingProvider(), dry_run=True)

    assert not (output_dir / "graph.json").exists()


def test_progress_is_printed_per_document(tmp_path, capsys):
    sources = _write_corpus(tmp_path)
    output_dir = tmp_path / "out"

    run_extraction_pipeline(sources, output_dir, _RecordingProvider())

    out = capsys.readouterr().out
    for source in sources:
        assert source.name in out


def test_vault_is_rendered_once_per_batch(tmp_path, monkeypatch):
    import app.ariadne.pipeline as pipeline

    calls = []
    monkeypatch.setattr(
        pipeline, "render_vault", lambda store, vault_dir: calls.append(vault_dir)
    )

    sources = _write_corpus(tmp_path)
    run_extraction_pipeline(sources, tmp_path / "out", _RecordingProvider())

    assert len(calls) == 1


def test_batch_can_stream_into_a_neo4j_store(tmp_path):
    connected_store().close()  # a clean server, and a skip if there isn't one
    sources = _write_corpus(tmp_path)
    output_dir = tmp_path / "out"
    graph_uri = uri_from_env()

    try:
        result = run_extraction_pipeline(
            sources, output_dir, _RecordingProvider(), graph_path=graph_uri
        )

        assert result.store.by_type(NodeType.EVIDENCE)

        # and it is idempotent across processes: reopening skips everything
        again = run_extraction_pipeline(
            sources, output_dir, _RecordingProvider(), graph_path=graph_uri
        )
        assert again.ingested == []
        assert len(again.skipped) == 3
    finally:
        connected_store().close()


def test_unreadable_source_is_recorded_as_a_failure(tmp_path):
    sources = _write_corpus(tmp_path, count=1)
    missing = tmp_path / "does-not-exist.txt"
    output_dir = tmp_path / "out"

    result = run_extraction_pipeline(
        [*sources, missing], output_dir, _RecordingProvider()
    )

    assert [Path(p) for p in result.ingested] == sources
    assert [Path(p) for p, _ in result.failed] == [missing]


def test_rejects_an_unknown_graph_path_suffix(tmp_path):
    source = _write_source(tmp_path)

    with pytest.raises(ValueError):
        run_extraction_pipeline(
            source,
            tmp_path / "out",
            FakeExtractionProvider(),
            graph_path=tmp_path / "graph.txt",
        )


# --- process discovery across sources (0030) ---


def _process_payload(process_name: str, step_name: str) -> dict:
    """One document's worth of extraction: a process, its step, and the
    shared Role/System both example documents mention."""
    return {
        "nodes": [
            {"id": "ev-1", "type": "Evidence", "properties": {"text": step_name}},
            {
                "id": "proc-1",
                "type": "Process",
                "properties": {"name": process_name},
                "evidence_ids": ["ev-1"],
            },
            {
                "id": "step-1",
                "type": "Step",
                "properties": {"name": step_name},
                "evidence_ids": ["ev-1"],
            },
            {
                "id": "role-ops",
                "type": "Role",
                "properties": {"name": "Operations"},
                "evidence_ids": ["ev-1"],
            },
            {
                "id": "system-sap",
                "type": "System",
                "properties": {"name": "SAP"},
                "evidence_ids": ["ev-1"],
            },
        ],
        "edges": [
            {
                "type": "then",
                "source": "proc-1",
                "target": "step-1",
                "evidence_ids": ["ev-1"],
            },
            {
                "type": "performed_by",
                "source": "step-1",
                "target": "role-ops",
                "evidence_ids": ["ev-1"],
            },
            {
                "type": "uses",
                "source": "step-1",
                "target": "system-sap",
                "evidence_ids": ["ev-1"],
            },
        ],
    }


class _PayloadByTextProvider:
    def __init__(self, payload_by_text: dict) -> None:
        self._payload_by_text = payload_by_text

    def extract(self, text):
        return FakeExtractionProvider(self._payload_by_text[text]).extract(text)


def _two_process_corpus(tmp_path: Path) -> tuple[list[Path], _PayloadByTextProvider]:
    text_a = "Source A: how we handle a returned order."
    text_b = "Source B: how we onboard a new supplier."
    source_a = tmp_path / "a.txt"
    source_a.write_text(text_a)
    source_b = tmp_path / "b.txt"
    source_b.write_text(text_b)
    provider = _PayloadByTextProvider(
        {
            text_a: _process_payload("Returned order handling", "Receive return"),
            text_b: _process_payload("Supplier onboarding", "Collect supplier data"),
        }
    )
    return [source_a, source_b], provider


def test_process_nodes_survive_namespacing_and_resolution_round_trip(tmp_path):
    text = "Source: how we handle a returned order."
    source = tmp_path / "a.txt"
    source.write_text(text)
    provider = _PayloadByTextProvider(
        {text: _process_payload("Returned order handling", "Receive return")}
    )

    store = run_extraction_pipeline([source], tmp_path / "out", provider).store

    processes = store.by_type(NodeType.PROCESS)
    assert len(processes) == 1
    assert processes[0].id.endswith("-proc-1")
    assert processes[0].id != "proc-1"  # namespaced by source digest

    then_edges = store.by_type(EdgeType.THEN)
    assert len(then_edges) == 1
    assert then_edges[0].source == processes[0].id
    assert validate(store) == []

    resolved = resolve(store)
    assert len(resolved.by_type(NodeType.PROCESS)) == 1
    assert validate(resolved) == []


def test_two_documents_two_processes_share_one_role_and_one_system(tmp_path):
    sources, provider = _two_process_corpus(tmp_path)

    store = run_extraction_pipeline(sources, tmp_path / "out", provider).store
    resolved = resolve(store)

    processes = resolved.by_type(NodeType.PROCESS)
    assert {p.properties["name"] for p in processes} == {
        "Returned order handling",
        "Supplier onboarding",
    }
    assert len(resolved.by_type(NodeType.ROLE)) == 1
    assert len(resolved.by_type(NodeType.SYSTEM)) == 1
    # each process still roots its own step, and the shared role/system are
    # reached from both rather than duplicated per process
    then_sources = {e.source for e in resolved.by_type(EdgeType.THEN)}
    assert then_sources == {p.id for p in processes}
    assert validate(resolved) == []
