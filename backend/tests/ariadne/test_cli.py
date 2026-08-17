"""Tests for the ariadne CLI's ``extract`` subcommand.

These tests must never touch the network: the live Anthropic provider
factory is monkeypatched out and replaced with the offline
``FakeExtractionProvider``.
"""

import json
import re
from pathlib import Path

import app.ariadne.cli as cli
from app.ariadne.extraction import FakeExtractionProvider
from app.ariadne.graph_store import load_graph, open_store
from app.ariadne.schema import NodeType
from tests.neo4j_fixtures import connected_store, uri_from_env

FIXTURE_DIR = Path(__file__).parent.parent / "fixtures" / "returned_order"
GOLD_TREE_PATH = FIXTURE_DIR / "gold_tree.json"


def test_extract_subcommand_writes_graph_and_vault(tmp_path, monkeypatch):
    monkeypatch.setattr(cli, "_default_provider", lambda: FakeExtractionProvider())

    source = tmp_path / "transcript.txt"
    source.write_text("We receive the returned order and log it.")
    output_dir = tmp_path / "out"

    exit_code = cli.main(["extract", str(source), "--output-dir", str(output_dir)])

    assert exit_code == 0
    assert (output_dir / "graph.json").exists()
    assert (output_dir / "vault").is_dir()
    assert list((output_dir / "vault").glob("*.md"))


def test_extract_subcommand_accepts_multiple_sources_and_merges_graph(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(cli, "_default_provider", lambda: FakeExtractionProvider())

    source_a = tmp_path / "a.txt"
    source_a.write_text("We receive the returned order and log it.")
    source_b = tmp_path / "b.txt"
    source_b.write_text("We inspect the returned item for damage.")
    output_dir = tmp_path / "out"

    exit_code = cli.main(
        [
            "extract",
            str(source_a),
            str(source_b),
            "--output-dir",
            str(output_dir),
        ]
    )

    assert exit_code == 0
    graph = json.loads((output_dir / "graph.json").read_text())
    evidence_sources = {
        n["properties"]["source"]
        for n in graph["nodes"]
        if n["type"] == "Evidence" and "source" in n["properties"]
    }
    assert evidence_sources == {str(source_a), str(source_b)}


def test_extract_subcommand_default_output_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(cli, "_default_provider", lambda: FakeExtractionProvider())
    monkeypatch.chdir(tmp_path)

    source = tmp_path / "transcript.txt"
    source.write_text("We receive the returned order and log it.")

    exit_code = cli.main(["extract", str(source)])

    assert exit_code == 0
    assert Path("output/graph.json").exists()


def test_extract_subcommand_appends_a_log_entry(tmp_path, monkeypatch):
    monkeypatch.setattr(cli, "_default_provider", lambda: FakeExtractionProvider())

    source = tmp_path / "transcript.txt"
    source.write_text("We receive the returned order and log it.")
    output_dir = tmp_path / "out"

    cli.main(["extract", str(source), "--output-dir", str(output_dir)])

    headings = [
        line
        for line in (output_dir / "vault" / "log.md").read_text().splitlines()
        if line.startswith("## [")
    ]
    assert len(headings) == 1
    assert re.match(
        r"^## \[\d{4}-\d{2}-\d{2}\] extract \| 1 source -> "
        r"1 ingested, 0 skipped, 0 failed, \d+ nodes, \d+ edges$",
        headings[0],
    )


def test_extract_subcommand_writes_one_log_entry_per_batch(tmp_path, monkeypatch):
    monkeypatch.setattr(cli, "_default_provider", lambda: FakeExtractionProvider())

    sources = []
    for index in range(3):
        source = tmp_path / f"doc{index}.txt"
        source.write_text(f"Document {index} about returns.")
        sources.append(str(source))
    output_dir = tmp_path / "out"

    cli.main(["extract", *sources, "--output-dir", str(output_dir)])
    cli.main(["extract", *sources, "--output-dir", str(output_dir)])

    headings = [
        line
        for line in (output_dir / "vault" / "log.md").read_text().splitlines()
        if line.startswith("## [")
    ]
    assert len(headings) == 2
    assert "3 sources -> 3 ingested, 0 skipped, 0 failed" in headings[0]
    assert "3 sources -> 0 ingested, 3 skipped, 0 failed" in headings[1]


class _FailingProvider:
    """Extracts normally except for one document, which raises."""

    def __init__(self, fail_on):
        self._fail_on = fail_on

    def extract(self, text):
        if self._fail_on in text:
            raise RuntimeError("provider exploded")
        return FakeExtractionProvider().extract(text)


def test_extract_subcommand_exits_nonzero_when_a_document_fails(
    tmp_path, monkeypatch, capsys
):
    monkeypatch.setattr(
        cli, "_default_provider", lambda: _FailingProvider("Document 1")
    )

    sources = []
    for index in range(2):
        source = tmp_path / f"doc{index}.txt"
        source.write_text(f"Document {index} about returns.")
        sources.append(str(source))
    output_dir = tmp_path / "out"

    exit_code = cli.main(["extract", *sources, "--output-dir", str(output_dir)])

    assert exit_code == 1
    out = capsys.readouterr().out
    assert "1 ingested, 0 skipped, 1 failed" in out
    assert (output_dir / "graph.json").exists()  # the good document was committed


def test_extract_dry_run_reports_without_calling_the_provider(
    tmp_path, monkeypatch, capsys
):
    def _explode():
        raise AssertionError("dry run must not build a provider")

    monkeypatch.setattr(cli, "_default_provider", _explode)

    source = tmp_path / "transcript.txt"
    source.write_text("We receive the returned order and log it.")
    output_dir = tmp_path / "out"

    exit_code = cli.main(
        ["extract", str(source), "--output-dir", str(output_dir), "--dry-run"]
    )

    assert exit_code == 0
    assert "1 ingested, 0 skipped" in capsys.readouterr().out
    assert not (output_dir / "graph.json").exists()


def test_extract_subcommand_can_target_a_neo4j_graph(tmp_path, monkeypatch):
    store = connected_store()
    store.close()
    monkeypatch.setattr(cli, "_default_provider", lambda: FakeExtractionProvider())

    source = tmp_path / "transcript.txt"
    source.write_text("We receive the returned order and log it.")
    output_dir = tmp_path / "out"

    exit_code = cli.main(
        [
            "extract",
            str(source),
            "--output-dir",
            str(output_dir),
            "--graph",
            uri_from_env(),
        ]
    )

    assert exit_code == 0
    store = open_store(uri_from_env())
    try:
        assert store.by_type(NodeType.EVIDENCE)
    finally:
        store.clear()
        store.close()


def test_gaps_subcommand_reports_verdicts_and_data_gaps(capsys):
    exit_code = cli.main(["gaps", str(GOLD_TREE_PATH)])

    output = capsys.readouterr().out
    assert exit_code == 0
    assert "decision-item-passes-inspection" in output
    assert "blocked" in output
    assert "decision-customer-resolution" in output
    assert "automatable" in output
    # The element no decision reads, and its terminus.
    assert "data-received-size" in output
    assert "role-customer" in output
    # A system-backed element is not a gap.
    assert "data-rma-record" not in output


def test_validate_subcommand_exits_zero_for_clean_graph(capsys):
    exit_code = cli.main(["validate", str(GOLD_TREE_PATH)])

    assert exit_code == 0
    assert "no provenance violations" in capsys.readouterr().out


def test_validate_subcommand_exits_nonzero_and_prints_violations(tmp_path, capsys):
    graph_path = tmp_path / "graph.json"
    graph_path.write_text(
        json.dumps(
            {
                "nodes": [
                    {
                        "id": "step-a",
                        "type": "Step",
                        "properties": {},
                        "evidence_ids": ["evidence-does-not-exist"],
                    }
                ],
                "edges": [],
            }
        )
    )

    exit_code = cli.main(["validate", str(graph_path)])

    captured = capsys.readouterr().out
    assert exit_code != 0
    assert "evidence-does-not-exist" in captured


def test_eval_subcommand_prints_metrics(capsys):
    exit_code = cli.main(["eval", str(GOLD_TREE_PATH), str(GOLD_TREE_PATH)])

    assert exit_code == 0
    output = capsys.readouterr().out
    assert "Nodes" in output
    assert "Edges" in output
    assert "Grounding" in output
    assert "100.0%" in output


def test_resolve_subcommand_writes_resolved_graph_and_vault(tmp_path):
    graph_path = tmp_path / "graph.json"
    graph_path.write_text(
        json.dumps(
            {
                "nodes": [
                    {
                        "id": "ev-1",
                        "type": "Evidence",
                        "properties": {"text": "some source text"},
                        "evidence_ids": [],
                    },
                    {
                        "id": "role-support-a",
                        "type": "Role",
                        "properties": {"name": "Support"},
                        "evidence_ids": ["ev-1"],
                    },
                    {
                        "id": "role-support-b",
                        "type": "Role",
                        "properties": {"name": "Support"},
                        "evidence_ids": ["ev-1"],
                    },
                ],
                "edges": [],
            }
        )
    )
    output_dir = tmp_path / "out"

    exit_code = cli.main(["resolve", str(graph_path), "--output-dir", str(output_dir)])

    assert exit_code == 0
    resolved = json.loads((output_dir / "graph.json").read_text())
    role_nodes = [n for n in resolved["nodes"] if n["type"] == "Role"]
    assert len(role_nodes) == 1
    assert (output_dir / "vault").is_dir()
    assert list((output_dir / "vault").glob("*.md"))


def test_resolve_subcommand_appends_a_log_entry_with_merge_count(tmp_path):
    graph_path = tmp_path / "graph.json"
    graph_path.write_text(
        json.dumps(
            {
                "nodes": [
                    {
                        "id": "ev-1",
                        "type": "Evidence",
                        "properties": {"text": "some source text"},
                        "evidence_ids": [],
                    },
                    {
                        "id": "role-support-a",
                        "type": "Role",
                        "properties": {"name": "Support"},
                        "evidence_ids": ["ev-1"],
                    },
                    {
                        "id": "role-support-b",
                        "type": "Role",
                        "properties": {"name": "Support"},
                        "evidence_ids": ["ev-1"],
                    },
                ],
                "edges": [],
            }
        )
    )
    output_dir = tmp_path / "out"

    cli.main(["resolve", str(graph_path), "--output-dir", str(output_dir)])

    headings = [
        line
        for line in (output_dir / "vault" / "log.md").read_text().splitlines()
        if line.startswith("## [")
    ]
    assert len(headings) == 1
    assert re.match(
        r"^## \[\d{4}-\d{2}-\d{2}\] resolve \| .*graph\.json -> "
        r"2 nodes, 0 edges, 1 merged$",
        headings[0],
    )


def test_resolve_subcommand_output_passes_validation(tmp_path, capsys):
    output_dir = tmp_path / "out"
    cli.main(["resolve", str(GOLD_TREE_PATH), "--output-dir", str(output_dir)])

    exit_code = cli.main(["validate", str(output_dir / "graph.json")])

    assert exit_code == 0
    assert "no provenance violations" in capsys.readouterr().out


def test_resolve_subcommand_without_adjudicate_flag_never_constructs_adjudicator(
    monkeypatch, tmp_path
):
    def _explode():
        raise AssertionError("adjudicator should not be constructed")

    monkeypatch.setattr(cli, "PydanticAIAdjudicator", _explode)
    output_dir = tmp_path / "out"

    exit_code = cli.main(
        [
            "resolve",
            str(GOLD_TREE_PATH),
            "--output-dir",
            str(output_dir),
        ]
    )

    assert exit_code == 0


def test_resolve_subcommand_with_adjudicate_flag_constructs_adjudicator(
    monkeypatch, tmp_path
):
    constructed = []

    class _RecordingAdjudicator:
        def __init__(self):
            constructed.append(self)

        def same_entity(self, node_a, node_b):
            return False

    monkeypatch.setattr(cli, "PydanticAIAdjudicator", _RecordingAdjudicator)
    output_dir = tmp_path / "out"

    exit_code = cli.main(
        [
            "resolve",
            str(GOLD_TREE_PATH),
            "--output-dir",
            str(output_dir),
            "--adjudicate",
        ]
    )

    assert exit_code == 0
    assert len(constructed) == 1


def test_query_find_prints_ranked_matches(capsys):
    exit_code = cli.main(["query", str(GOLD_TREE_PATH), "find", "warehouse"])

    assert exit_code == 0
    assert "role-warehouse" in capsys.readouterr().out


def test_query_describe_prints_node_and_evidence(capsys):
    exit_code = cli.main(
        ["query", str(GOLD_TREE_PATH), "describe", "step-record-inspection-approved"]
    )

    assert exit_code == 0
    output = capsys.readouterr().out
    assert "step-record-inspection-approved" in output
    assert "evidence" in output


def test_query_describe_unknown_node_exits_nonzero(capsys):
    exit_code = cli.main(
        ["query", str(GOLD_TREE_PATH), "describe", "node-does-not-exist"]
    )

    assert exit_code != 0
    assert "no such node" in capsys.readouterr().out


def test_query_walk_prints_neighbors(capsys):
    exit_code = cli.main(["query", str(GOLD_TREE_PATH), "walk", "step-open-rma"])

    assert exit_code == 0
    assert "step-send-shipping-label" in capsys.readouterr().out


def test_query_path_prints_node_chain(capsys):
    exit_code = cli.main(
        ["query", str(GOLD_TREE_PATH), "path", "step-open-rma", "step-process-refund"]
    )

    assert exit_code == 0
    output = capsys.readouterr().out
    assert "step-open-rma" in output
    assert "step-process-refund" in output


def test_query_what_happens_prints_downstream_nodes(capsys):
    exit_code = cli.main(
        ["query", str(GOLD_TREE_PATH), "what-happens", "step-open-rma"]
    )

    assert exit_code == 0
    assert "step-send-shipping-label" in capsys.readouterr().out


def test_export_subcommand_prints_the_tree_as_mermaid(capsys):
    exit_code = cli.main(["export", str(GOLD_TREE_PATH)])

    assert exit_code == 0
    output = capsys.readouterr().out
    assert output.startswith("flowchart TD")
    # The tree, and only the tree: provenance is not control flow.
    assert "evidence" not in output.lower()


def test_export_subcommand_renders_one_steps_io_as_a_sequence(capsys):
    exit_code = cli.main(
        [
            "export",
            str(GOLD_TREE_PATH),
            "--format",
            "sequence",
            "--step",
            "step-create-replacement-order",
        ]
    )

    assert exit_code == 0
    output = capsys.readouterr().out
    assert output.startswith("sequenceDiagram")
    assert "role_ops->>system_order_mgmt: write Replacement order" in output


def test_export_sequence_without_a_step_exits_nonzero(capsys):
    exit_code = cli.main(
        [
            "export",
            str(GOLD_TREE_PATH),
            "--format",
            "sequence",
        ]
    )

    assert exit_code != 0
    assert "--step" in capsys.readouterr().err


def test_export_subcommand_rejects_unknown_format(capsys):
    exit_code = cli.main(["export", str(GOLD_TREE_PATH), "--format", "bpmn"])

    assert exit_code != 0
    assert "bpmn" in capsys.readouterr().err.lower()


def _run(argv, capsys):
    exit_code = cli.main(argv)
    return exit_code, capsys.readouterr()


def test_neo4j_and_json_backends_produce_byte_identical_cli_output(capsys):
    """The headline parity test: every read-side subcommand must behave
    identically regardless of which GraphStore backend it's pointed at."""
    store = connected_store()
    load_graph(store, GOLD_TREE_PATH)
    store.close()

    commands = [
        ["validate", "{graph}"],
        ["query", "{graph}", "describe", "step-record-inspection-approved"],
        ["query", "{graph}", "what-happens", "step-open-rma"],
        ["export", "{graph}"],
        [
            "export",
            "{graph}",
            "--format",
            "sequence",
            "--step",
            "step-create-replacement-order",
        ],
    ]

    try:
        for command in commands:
            json_argv = [arg.format(graph=str(GOLD_TREE_PATH)) for arg in command]
            json_exit, json_captured = _run(json_argv, capsys)

            bolt_argv = [arg.format(graph=uri_from_env()) for arg in command]
            bolt_exit, bolt_captured = _run(bolt_argv, capsys)

            assert bolt_exit == json_exit, command
            assert bolt_captured.out == json_captured.out, command
            assert bolt_captured.err == json_captured.err, command
    finally:
        cleanup = connected_store()
        cleanup.close()
