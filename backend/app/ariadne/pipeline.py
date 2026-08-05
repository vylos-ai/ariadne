"""Extraction pipeline: source document -> evidence-grounded graph + vault.

Wires provenance in from the start (see CLAUDE.md): the source document
becomes an ``Evidence`` node, and every edge produced by the extraction
provider is guaranteed to reference it -- in addition to whatever evidence
the provider itself attached -- so nothing lands in the graph without a
pointer back to the source material.

Ingestion is batch-shaped but *not* batch-dependent (task 0036): node ids are
namespaced by source content, never by how many documents this particular
call was handed, and each document is committed as it completes. A batch is
therefore resumable and idempotent -- re-running it over the same sources
finishes what is missing and re-does nothing.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from pathlib import Path

from app.ariadne.extraction import ExtractionProvider
from app.ariadne.graph_store import (
    GraphStore,
    InMemoryGraphStore,
    dump_graph,
    open_store,
)
from app.ariadne.schema import Node, NodeType
from app.ariadne.vault import render_vault


@dataclass
class BatchResult:
    """Outcome of one ingestion batch: the store plus per-document outcomes."""

    store: GraphStore
    ingested: list[Path] = field(default_factory=list)
    skipped: list[Path] = field(default_factory=list)
    failed: list[tuple[Path, str]] = field(default_factory=list)

    def summary(self) -> str:
        """One-line count summary, used in CLI output and vault log entries."""
        return (
            f"{len(self.ingested)} ingested, {len(self.skipped)} skipped, "
            f"{len(self.failed)} failed"
        )


def _source_evidence_id(text: str) -> str:
    """Deterministic id for a source document's Evidence node.

    Derived from a content hash, so identical source text always produces
    the same evidence id regardless of the file's path/name -- this is what
    makes repeated pipeline runs over the same content deterministic, and it
    doubles as the idempotency key for ingestion: a renamed file is correctly
    recognised as already ingested, an edited one as new.
    """
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()[:12]
    return f"evidence-source-{digest}"


def _namespace_id(node_id: str, digest: str) -> str:
    """Prefix an extracted node id with its source's content-hash digest.

    Two sources that each extract e.g. ``role-support`` must not collide in
    the merged graph -- entity resolution (0012), not the pipeline, decides
    whether those are "the same" role. Namespacing keeps them distinct until
    then. Applied unconditionally: making it depend on how many documents a
    single call was given would make ids a function of batch shape.
    """
    return f"{digest}-{node_id}"


def _add_source_to_graph(
    source_path: str | Path,
    store: GraphStore,
    provider: ExtractionProvider,
) -> None:
    """Extract one source document into ``store``, namespacing its ids.

    Runs ``provider`` over the text first, then writes the source's
    ``Evidence`` node followed by every extracted node/edge -- with ids
    namespaced to this source so they can't collide with another source's --
    wiring the source evidence into every extracted edge along the way.

    Extraction happens before any write so a provider failure leaves nothing
    behind: no evidence node means the document is retried on the next run
    rather than silently counted as done.
    """
    source_path = Path(source_path)
    text = source_path.read_text()

    result = provider.extract(text)

    evidence_id = _source_evidence_id(text)
    digest = evidence_id.removeprefix("evidence-source-")
    store.add_node(
        Node(
            id=evidence_id,
            type=NodeType.EVIDENCE,
            properties={"source": str(source_path), "text": text},
        )
    )

    id_map = {node.id: _namespace_id(node.id, digest) for node in result.nodes}

    for node in result.nodes:
        if node.id == evidence_id:
            continue  # the source evidence node is authoritative; skip provider dupes
        node.id = id_map[node.id]
        node.evidence_ids = [id_map.get(e, e) for e in node.evidence_ids]
        store.add_node(node)

    for edge in result.edges:
        edge.source = id_map.get(edge.source, edge.source)
        edge.target = id_map.get(edge.target, edge.target)
        edge.evidence_ids = [id_map.get(e, e) for e in edge.evidence_ids]
        if evidence_id not in edge.evidence_ids:
            edge.evidence_ids = [*edge.evidence_ids, evidence_id]
        store.add_edge(edge)


def _commit(store: GraphStore, graph_location: str | Path) -> None:
    """Persist a just-completed document. Durable backends already are.

    The graph's containing directory is created here rather than up front
    because this is the one branch that knows the location is a file at all
    -- for a server-backed store it is a URI, and ``Path(uri).parent`` is a
    directory nobody asked for.
    """
    if isinstance(store, InMemoryGraphStore):
        Path(graph_location).parent.mkdir(parents=True, exist_ok=True)
        dump_graph(store, graph_location)


def _already_ingested(store: GraphStore, source_path: Path) -> bool:
    """True if this document's content is already in ``store``."""
    return store.get_node(_source_evidence_id(source_path.read_text())) is not None


def run_extraction_pipeline(
    source_paths: str | Path | list[str | Path],
    output_dir: str | Path,
    provider: ExtractionProvider | None,
    graph_path: str | Path | None = None,
    dry_run: bool = False,
) -> BatchResult:
    """Ingest one or more source documents into a graph, resumably.

    Each source becomes its own ``Evidence`` node, with its extracted node ids
    namespaced so identical ids from different sources don't collide --
    duplicates are left in the merged graph for entity resolution (0012) to
    collapse later. Documents whose content is already in the store are
    skipped, and a document that fails is recorded and stepped over rather
    than aborting the batch.

    The graph is written to ``graph_path`` (default ``output_dir/graph.json``;
    a .json file or a bolt:// URI, backend chosen by ``open_store``) as each
    document completes;
    the vault at ``output_dir/vault`` is rendered once, at the end.

    With ``dry_run`` set, nothing is extracted or written -- the result only
    reports which documents *would* be ingested versus skipped, and
    ``provider`` may be ``None`` since it is never called (a cost estimate
    must not require credentials).
    """
    if isinstance(source_paths, (str, Path)):
        source_paths = [source_paths]
    sources = [Path(source_path) for source_path in source_paths]

    output_dir = Path(output_dir)
    # Deliberately *not* coerced to a Path: open_store also accepts a bolt://
    # URI, and Path("bolt://host:7687") silently collapses the "//" into a
    # relative path that addresses nothing.
    graph_location = graph_path if graph_path is not None else output_dir / "graph.json"
    if not dry_run:
        output_dir.mkdir(parents=True, exist_ok=True)

    store = open_store(graph_location, create=True)
    result = BatchResult(store=store)

    for index, source_path in enumerate(sources, start=1):
        progress = f"[{index}/{len(sources)}] {source_path}"
        try:
            if _already_ingested(store, source_path):
                result.skipped.append(source_path)
                print(f"{progress}: skipped (already ingested)")
                continue
            if dry_run:
                result.ingested.append(source_path)
                print(f"{progress}: would ingest")
                continue
            _add_source_to_graph(source_path, store, provider)
            _commit(store, graph_location)
            result.ingested.append(source_path)
            print(f"{progress}: ingested")
        except Exception as error:  # one bad document must not sink the batch
            result.failed.append((source_path, f"{type(error).__name__}: {error}"))
            print(f"{progress}: failed ({type(error).__name__}: {error})")

    if not dry_run:
        render_vault(store, output_dir / "vault")

    return result
