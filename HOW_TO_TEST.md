# How to test Ariadne (state: tasks 0001–0042, Phases 0–3 + Phase 4 slice)

Everything below runs from the repo root and exercises the **domain core**:
the CLI, the MCP server and the extract → resolve → eval loop. None of it
needs Postgres, Docker or the frontend — that decoupling is deliberate, and
these commands are the proof it still holds. Steps 1–4 need **no API key**.
Step 5 (live extraction) is the only one that talks to a real LLM provider.

For the web stack — auth, the React app, the graph API — see `development.md`
and `deployment.md`. There is no `ariadne serve`: task 0042 replaced it with
the FastAPI app (`docker compose up -d`), because pointing the domain CLI at
`app.main:app` would have made it depend on Postgres settings and a built
frontend.

## 0. One-time setup for the live test

Copy `.env.example` to `.env` (gitignored — never commit it) and uncomment
**one** provider profile in Part B. Part A (the stack settings) is not needed
for anything on this page:

```bash
cp .env.example .env
# edit .env: uncomment exactly one profile, fill in your real key
set -a; source .env; set +a
```

All LLM configuration flows through `app.ariadne.llm.build_model()`, which reads
three environment variables — `ARIADNE_LLM_MODEL`, `ARIADNE_LLM_BASE_URL`,
`ARIADNE_LLM_API_KEY` — so switching providers for step 5 below never
requires a source change, only a different `.env`.

> Anthropic-native profile: leave `ARIADNE_LLM_BASE_URL` unset. The model
> string keeps its `anthropic:` prefix and auth comes from the standard
> `ANTHROPIC_API_KEY` variable (not `ARIADNE_LLM_API_KEY`). Any other
> provider (Ollama, OpenRouter, ...) requires `ARIADNE_LLM_BASE_URL` set and
> an **unprefixed** `ARIADNE_LLM_MODEL` — `build_model()` raises otherwise.

> Optional tracing: set `ARIADNE_TRACE=1` (or `LOGFIRE_TOKEN=...` to ship
> traces to a Logfire project) before running any `ariadne` command to see
> which prompt, model, and response went by. It's opt-in and
> failure-tolerant — unset (the default) is a silent no-op, and a broken or
> unreachable Logfire backend never blocks the run.

## 1. Automated suite

```bash
uv run pytest                # 324 tests, incl. offline Phase 1 + Phase 2 baselines
uv run ruff check .          # lint
uv run ruff format --check . # formatting (conventions pinned in pyproject.toml)
```

That is the repo-root suite: the domain core, the graph API router and the
kanban tooling. The template's auth/user suite needs a live Postgres and runs
separately via `bash scripts/test.sh` from `backend/`.

The Phase 2 baseline is the interesting regression gate — full
extract → resolve → eval loop, offline with recorded payloads. It asserts the
committed metrics (node F1 0.649 unresolved → 0.941 resolved):

```bash
uv run pytest backend/tests/ariadne/test_baseline.py -v
```

## 2. Hands-on CLI against the gold graph

The Phase 0 gold standard is a complete graph of the "returned order" process:

```bash
GOLD=backend/tests/fixtures/returned_order/gold_graph.json

uv run ariadne validate $GOLD                          # provenance → 0 violations
uv run ariadne query $GOLD find "inspect"              # fuzzy label lookup
uv run ariadne query $GOLD describe step-inspect-item  # node + evidence-grounded facts
uv run ariadne query $GOLD what-happens step-open-rma  # downstream closure
uv run ariadne query $GOLD path step-open-rma step-process-refund
uv run ariadne resolve $GOLD --output-dir /tmp/resolved
uv run ariadne eval /tmp/resolved/graph.json $GOLD     # → P/R/F1 all 1.000
```

Expected `describe` output shape (every fact carries its evidence):

```
step-inspect-item (ProcessStep)
  triggers <- step-send-label (Send shipping label)  evidence=['evidence-interview-ops-lead']
  owned_by -> role-warehouse (Warehouse)  evidence=['evidence-email-warehouse-escalation']
  ...
```

### 2a. Same commands against a different store backend

`open_store()` picks the backend from the location and nothing downstream knows
which one it got. Every read-side subcommand (`validate`, `query`, `export`)
therefore works identically against a live Neo4j — only the argument changes
from a path to a URI.

```bash
docker compose up -d --wait neo4j
set -a; source .env; set +a          # NEO4J_USER / NEO4J_PASSWORD

uv run python -c "
from app.ariadne.graph_store import load_graph, open_store
store = open_store('$NEO4J_URI')
store.clear()
load_graph(store, 'backend/tests/fixtures/returned_order/gold_tree.json')
store.close()
"

uv run ariadne validate $NEO4J_URI
uv run ariadne query $NEO4J_URI describe step-inspect-item
uv run ariadne query $NEO4J_URI what-happens step-open-rma
uv run ariadne export $NEO4J_URI
```

Output is byte-identical to the `.json` invocations above — this is
regression-tested in `backend/tests/ariadne/test_cli.py`.

Then look at it in Neo4j Browser (<http://localhost:7474>) and run:

```cypher
MATCH (n)-[r]->(m) RETURN n, r, m
```

Nodes should carry real schema labels (`:Step`, `:Decision`, `:DataElement`,
`:Role`, `:Evidence`, … each alongside `:AriadneNode`) and relationships real
edge-type names (`then`, `reads`, `performed_by`, `derived_from`). One
undifferentiated `:Node` blob would mean the label mapping is broken — that is
what the Browser view is for.

### 2b. Put the gold tree in front of the running app

The graph view reads `GET /api/v1/graph`, which reads whatever the stack's
`GRAPH_STORE` points at — so an empty store shows "The graph is empty", and
running the Neo4j conformance suite empties it (it calls `clear()`). The
one-liner that refills it is the same `load_graph` call as above, and it is
the fixture the Playwright graph specs expect:

```bash
docker compose up -d                 # backend on :8000, Neo4j on :7687
set -a; source .env; set +a          # NEO4J_URI / NEO4J_USER / NEO4J_PASSWORD

uv run python -c "
from app.ariadne.graph_store import load_graph, open_store
store = open_store('$NEO4J_URI')
store.clear()
load_graph(store, 'backend/tests/fixtures/returned_order/gold_tree.json')
print(len(store.all_nodes()), 'nodes,', len(store.all_edges()), 'edges')
"                                    # -> 35 nodes, 60 edges

curl -s localhost:8000/api/v1/graph | head -c 200
```

Then open <http://localhost:5173/graph> (or the built app on :8000). If the
API answers 500 with `node carries no Ariadne node-type label`, the backend
container is running code older than the node type it was handed — rebuild it
with `docker compose up -d --build backend`, because the compose file syncs
`./backend` only under `docker compose watch`.

## 3. Diagram projection

```bash
uv run ariadne export $GOLD > process.mmd
```

Paste `process.mmd` into <https://mermaid.live> (or any GitHub markdown file)
→ flowchart with role swimlanes, decisions as diamonds, no evidence nodes.

## 4. MCP — let Claude query the graph (Phase 3 payoff)

```bash
claude mcp add ariadne -- uv run --project /home/demiurg/Projekte/Ariadne \
    ariadne mcp /home/demiurg/Projekte/Ariadne/backend/tests/fixtures/returned_order/gold_graph.json
```

Then start a new Claude Code session and ask:
*"What happens when a returned order comes in? Who owns the inspection?"*
Claude should answer via the `find_nodes` / `describe` / `what_happens` tools,
citing evidence ids. Remove again with `claude mcp remove ariadne`.

## 5. Live extraction quality, provider-parameterised (needs a key from step 0)

This is the payoff of tasks 0019–0022: the extract → validate → resolve →
eval loop runs unchanged against whichever provider `.env` points at. Costs a
few real API calls per run.

```bash
set -a; source .env; set +a

# --dry-run first: reports how many documents would be ingested vs already
# ingested, and costs nothing (the provider is never called).
uv run ariadne extract \
    backend/tests/fixtures/returned_order/*.txt \
    --output-dir /tmp/live --dry-run

uv run ariadne extract \
    backend/tests/fixtures/returned_order/email_customer_complaint.txt \
    backend/tests/fixtures/returned_order/email_warehouse_escalation.txt \
    backend/tests/fixtures/returned_order/interview_ops_lead.txt \
    --output-dir /tmp/live

# Re-running the same command is free: every document is already in the graph
# (keyed by content hash), so all three are skipped. Interrupt a run and
# re-issue it to see it resume where it stopped. Add --graph $NEO4J_URI to
# stream into Neo4j instead of graph.json.
uv run ariadne extract \
    backend/tests/fixtures/returned_order/*.txt \
    --output-dir /tmp/live

uv run ariadne validate /tmp/live/graph.json

# --adjudicate consults the LLM on ambiguity-band entity-resolution pairs
# (task 0021). Off by default — costs extra calls, worth trying once to see
# if it moves the resolved-graph F1.
uv run ariadne resolve /tmp/live/graph.json --output-dir /tmp/live-resolved
uv run ariadne resolve /tmp/live/graph.json --output-dir /tmp/live-resolved-adj \
    --adjudicate

uv run ariadne eval /tmp/live-resolved/graph.json \
    backend/tests/fixtures/returned_order/gold_graph.json
uv run ariadne eval /tmp/live-resolved-adj/graph.json \
    backend/tests/fixtures/returned_order/gold_graph.json
```

How to read the result:
- **Grounding** should be 100% — anything less is a provenance bug, not a
  quality issue.
- **Node/edge P/R/F1** vs gold is the honest extraction-quality number. The
  offline Phase 2 baseline (0.941 node F1) is plumbing verification, not a
  prediction — live numbers will likely be lower. If they're far off, the
  levers are the extraction instructions in `backend/app/ariadne/extraction.py` and
  the `--adjudicate` flag above, not the provider.

### Comparing models

Because every provider knob (`ARIADNE_LLM_MODEL`, `ARIADNE_LLM_BASE_URL`,
`ARIADNE_LLM_API_KEY`) is an environment variable, you can run the exact same
loop above against N models and diff the eval reports — nothing in the
pipeline changes, only `.env`:

> `.env.anthropic`, `.env.ollama`, and any other per-provider file below hold
> **real credentials**. They are matched by the `.env.*` rule in
> `.gitignore` (with `!.env.example` carving out the one file that's meant to
> be committed), so they're safe to create in the working tree — `git
> status` will never offer them up. Only `.env.example` is ever tracked.

```bash
# Run 1 — Anthropic native
set -a; source .env.anthropic; set +a
uv run ariadne extract ... --output-dir /tmp/live-anthropic
uv run ariadne resolve /tmp/live-anthropic/graph.json --output-dir /tmp/live-anthropic-resolved
uv run ariadne eval /tmp/live-anthropic-resolved/graph.json \
    backend/tests/fixtures/returned_order/gold_graph.json > /tmp/eval-anthropic.txt

# Run 2 — same loop, different .env (e.g. Ollama or OpenRouter profile)
set -a; source .env.ollama; set +a
uv run ariadne extract ... --output-dir /tmp/live-ollama
uv run ariadne resolve /tmp/live-ollama/graph.json --output-dir /tmp/live-ollama-resolved
uv run ariadne eval /tmp/live-ollama-resolved/graph.json \
    backend/tests/fixtures/returned_order/gold_graph.json > /tmp/eval-ollama.txt

diff /tmp/eval-anthropic.txt /tmp/eval-ollama.txt
```

(Keep one `.env.<provider>` file per profile you want to compare — see
`.env.example` for the three worked profiles — and source the one you want
before each run.)

Set `ARIADNE_TRACE=1` (or `LOGFIRE_TOKEN=...`) alongside any of the runs
above to inspect the actual prompts/responses per model in Logfire.
