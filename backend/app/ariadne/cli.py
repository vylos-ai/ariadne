"""Command-line entry point for Ariadne."""

import argparse
import sys
from datetime import date
from pathlib import Path

from app.ariadne.eval import evaluate_paths, format_report
from app.ariadne.export import to_mermaid, to_sequence
from app.ariadne.extraction import ExtractionProvider, PydanticAIExtractionProvider
from app.ariadne.graph_store import dump_graph, open_store
from app.ariadne.llm import configure_observability
from app.ariadne.mcp_server import build_server
from app.ariadne.pipeline import run_extraction_pipeline
from app.ariadne.query import describe, find_nodes, path, walk, what_happens
from app.ariadne.readiness import readiness
from app.ariadne.resolution import PydanticAIAdjudicator, resolve
from app.ariadne.schema import EdgeType
from app.ariadne.validation import validate
from app.ariadne.vault import append_log_entry, graph_counts, render_vault

SUBCOMMANDS = (
    "extract",
    "eval",
    "validate",
    "gaps",
    "resolve",
    "query",
    "export",
    "mcp",
)
QUERY_KINDS = ("find", "describe", "walk", "path", "what-happens")
#: Projections `ariadne export --format` accepts. BPMN-XML stays out of scope
#: until someone asks for it (task 0017).
_FORMATS = ("mermaid", "sequence")


def _default_provider() -> ExtractionProvider:
    """Build the live extraction provider. Kept as a seam for tests to patch."""
    return PydanticAIExtractionProvider()


def _today() -> str:
    """Today's date, injected into vault log entries. A seam for tests."""
    return date.today().isoformat()


def _extract(args: argparse.Namespace) -> int:
    # A dry run must not need credentials, so the provider is built lazily.
    provider = None if args.dry_run else _default_provider()
    result = run_extraction_pipeline(
        args.sources,
        args.output_dir,
        provider,
        graph_path=args.graph,
        dry_run=args.dry_run,
    )

    source_count = len(args.sources)
    plural = "" if source_count == 1 else "s"

    if args.dry_run:
        print(
            f"ariadne extract (dry run): {source_count} source{plural} -> "
            f"{result.summary()}"
        )
        return 0

    nodes, edges = graph_counts(result.store)
    append_log_entry(
        Path(args.output_dir) / "vault",
        _today(),
        "extract",
        f"{source_count} source{plural} -> {result.summary()}, "
        f"{nodes} nodes, {edges} edges",
    )

    print(
        f"ariadne extract: {result.summary()}; wrote graph + vault to {args.output_dir}"
    )
    for source_path, error in result.failed:
        print(f"  failed: {source_path}: {error}", file=sys.stderr)
    return 1 if result.failed else 0


def _eval(args: argparse.Namespace) -> int:
    report = evaluate_paths(args.candidate, args.gold)
    print(format_report(report))
    return 0


def _validate(args: argparse.Namespace) -> int:
    store = open_store(args.graph)
    violations = validate(store)

    if not violations:
        print("ariadne validate: no provenance violations found")
        return 0

    print(f"ariadne validate: {len(violations)} provenance violation(s) found")
    for violation in violations:
        print(f"  {violation}")
    return 1


def _format_element(element) -> str:
    termini = ", ".join(element.systems + element.roles) or "nothing"
    return f"{element.element_class:<13} {element.element_id}  rests on {termini}"


def _gaps(args: argparse.Namespace) -> int:
    """Report automation readiness. Findings, not violations, so always exit 0."""
    report = readiness(open_store(args.graph))

    print(
        f"ariadne gaps: {len(report.decisions)} decision(s), "
        f"{len(report.gaps)} data gap(s)"
    )
    for decision in report.decisions:
        print(f"  [{decision.verdict}] {decision.decision_id}")
        for element in decision.elements:
            print(f"    {_format_element(element)}")
    if report.gaps:
        print("  data gaps (every element that is not system-backed):")
        for element in report.gaps:
            print(f"    {_format_element(element)}")
    return 0


def _resolve(args: argparse.Namespace) -> int:
    store = open_store(args.graph)
    adjudicator = PydanticAIAdjudicator() if args.adjudicate else None
    resolved = resolve(store, adjudicator=adjudicator)

    output_dir = Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    dump_graph(resolved, output_dir / "graph.json")
    render_vault(resolved, output_dir / "vault")

    before_nodes, _ = graph_counts(store)
    nodes, edges = graph_counts(resolved)
    append_log_entry(
        output_dir / "vault",
        _today(),
        "resolve",
        f"{args.graph} -> {nodes} nodes, {edges} edges, {before_nodes - nodes} merged",
    )

    print(f"ariadne resolve: wrote resolved graph + vault to {output_dir}")
    return 0


def _query(args: argparse.Namespace) -> int:
    store = open_store(args.graph)
    kind = args.kind
    rest = args.args

    if kind == "find":
        text = " ".join(rest)
        for scored in find_nodes(store, text):
            print(f"{scored.score:.2f}  {scored.node.id}")
        return 0

    if kind == "describe":
        node, facts = describe(store, rest[0])
        if node is None:
            print(f"ariadne query: no such node {rest[0]!r}")
            return 1
        print(f"{node.id} ({node.type.value})")
        for fact in facts:
            arrow = "->" if fact.direction == "out" else "<-"
            print(
                f"  {fact.edge.type.value} {arrow} {fact.neighbor.id} "
                f"({fact.neighbor_label})  evidence={fact.evidence_ids}"
            )
        return 0

    if kind == "walk":
        edge_type = EdgeType(rest[1]) if len(rest) > 1 else None
        direction = rest[2] if len(rest) > 2 else "both"
        facts = walk(store, rest[0], edge_type=edge_type, direction=direction)
        for fact in facts:
            arrow = "->" if fact.direction == "out" else "<-"
            print(f"  {fact.edge.type.value} {arrow} {fact.neighbor.id}")
        return 0

    if kind == "path":
        result = path(store, rest[0], rest[1])
        if not result.nodes:
            print(f"ariadne query: no path from {rest[0]!r} to {rest[1]!r}")
            return 1
        print(" -> ".join(node.id for node in result.nodes))
        return 0

    if kind == "what-happens":
        facts = what_happens(store, rest[0])
        for fact in facts:
            print(f"  {fact.edge.type.value} -> {fact.neighbor.id}")
        return 0

    print(f"ariadne query: unknown kind {kind!r}, expected one of {QUERY_KINDS}")
    return 1


def _export(args: argparse.Namespace) -> int:
    """Render a projection of the graph to stdout.

    Two formats, because the model has two layers: ``mermaid`` draws the
    control-flow tree, ``sequence`` draws one ``Step``'s data I/O across the
    roles and systems it touches (``docs/process-model.md`` §1).
    """
    if args.format not in _FORMATS:
        print(
            f"ariadne export: unknown format {args.format!r} "
            f"(choose from {', '.join(sorted(_FORMATS))})",
            file=sys.stderr,
        )
        return 1
    if args.format == "sequence" and not args.step:
        print(
            "ariadne export: --format sequence needs --step STEP_ID: a "
            "sequence diagram is one step's I/O, not the whole graph",
            file=sys.stderr,
        )
        return 1

    store = open_store(args.graph)
    if args.format == "sequence":
        try:
            print(to_sequence(store, args.step))
        except KeyError as error:
            print(f"ariadne export: {error.args[0]}", file=sys.stderr)
            return 1
        return 0
    print(to_mermaid(store))
    return 0


def _mcp(args: argparse.Namespace) -> int:
    store = open_store(args.graph)
    server = build_server(store)
    server.run()  # blocks, serving over stdio
    return 0


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="ariadne")
    subparsers = parser.add_subparsers(dest="command")

    extract_parser = subparsers.add_parser(
        "extract", help="Extract a process graph from source material"
    )
    extract_parser.add_argument(
        "sources", nargs="+", help="Path(s) to one or more source documents"
    )
    extract_parser.add_argument(
        "--output-dir",
        default="output",
        help="Directory to write graph.json and the vault/ into (default: output)",
    )
    extract_parser.add_argument(
        "--graph",
        default=None,
        help=(
            "Graph store to ingest into: a .json file or a bolt:// URI; "
            "default: <output-dir>/graph.json"
        ),
    )
    extract_parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Report what would be ingested vs skipped, without calling the provider",
    )
    extract_parser.set_defaults(func=_extract)

    eval_parser = subparsers.add_parser(
        "eval", help="Evaluate extraction/resolution quality"
    )
    eval_parser.add_argument("candidate", help="Path to the candidate graph.json")
    eval_parser.add_argument("gold", help="Path to the gold-standard graph.json")
    eval_parser.set_defaults(func=_eval)

    validate_parser = subparsers.add_parser(
        "validate", help="Validate provenance and graph consistency"
    )
    validate_parser.add_argument(
        "graph", help="A graph store: a .json file or a bolt:// URI"
    )
    validate_parser.set_defaults(func=_validate)

    gaps_parser = subparsers.add_parser(
        "gaps",
        help="Compute automation readiness and data gaps from graph structure",
    )
    gaps_parser.add_argument(
        "graph", help="A graph store: a .json file or a bolt:// URI"
    )
    gaps_parser.set_defaults(func=_gaps)

    resolve_parser = subparsers.add_parser(
        "resolve", help="Resolve duplicate/near-duplicate entities in a graph"
    )
    resolve_parser.add_argument(
        "graph", help="A graph store: a .json file or a bolt:// URI"
    )
    resolve_parser.add_argument(
        "--output-dir",
        default="output",
        help="Directory to write the resolved graph.json and vault/ into "
        "(default: output)",
    )
    resolve_parser.add_argument(
        "--adjudicate",
        action="store_true",
        help="Consult an LLM adjudicator for ambiguity-band pairs (spends API "
        "credits; off by default).",
    )
    resolve_parser.set_defaults(func=_resolve)

    query_parser = subparsers.add_parser(
        "query", help="Ask a graph question (find/describe/walk/path/what-happens)"
    )
    query_parser.add_argument(
        "graph", help="A graph store: a .json file or a bolt:// URI"
    )
    query_parser.add_argument("kind", choices=QUERY_KINDS, help="Kind of query")
    query_parser.add_argument(
        "args", nargs="*", help="Arguments for the chosen query kind"
    )
    query_parser.set_defaults(func=_query)

    export_parser = subparsers.add_parser(
        "export", help="Render a projection (mermaid tree, or a step's sequence)"
    )
    export_parser.add_argument(
        "graph", help="A graph store: a .json file or a bolt:// URI"
    )
    export_parser.add_argument(
        "--format",
        default="mermaid",
        help=f"Projection to render (default: mermaid; one of {', '.join(_FORMATS)})",
    )
    export_parser.add_argument(
        "--step", help="The Step to sequence, for --format sequence"
    )
    export_parser.set_defaults(func=_export)

    mcp_parser = subparsers.add_parser(
        "mcp", help="Serve the query layer as an MCP server over stdio"
    )
    mcp_parser.add_argument(
        "graph", help="A graph store: a .json file or a bolt:// URI"
    )
    mcp_parser.set_defaults(func=_mcp)

    return parser


def main(argv: list[str] | None = None) -> int:
    configure_observability()
    parser = _build_parser()
    args = parser.parse_args(argv)

    if not hasattr(args, "func"):
        parser.print_help()
        return 0

    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
