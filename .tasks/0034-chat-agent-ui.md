---
status: backlog
priority: high
owner:
created: 2026-07-29
updated: 2026-07-29
---

# Chat panel: a Pydantic AI agent over the graph

## Description

Extraction is not a one-shot operation on messy human sources — it leaves open
questions. A document says "then it goes to Maria for approval" without saying
what Maria's role is, or two sources contradict each other on who owns a step,
or a process boundary is genuinely ambiguous. Today there is nowhere to resolve
any of that. The user sees the extracted graph, notices it is wrong or thin, and
has no move except editing files by hand or re-running extraction and hoping.

A chat panel in the UI closes that loop: ask the agent what it found, ask why it
concluded something, answer its clarifying questions, and have the answers
become part of the graph.

The infrastructure for this already exists and should be reused, not rebuilt:

- **Pydantic AI** is already the LLM layer — `extraction.py` and `resolution.py`
  both drive `Agent(...)` instances, and `llm.py::build_model()` is the
  provider-agnostic model factory.
- **Logfire** is already wired — `llm.py:72-73` calls `logfire.configure()` and
  `logfire.instrument_pydantic_ai()`, so agent runs are traced the moment the
  agent is built through the existing factory. Build the chat agent through
  `build_model()` and observability is inherited for free.
- **The graph query tools already exist** — `query.py` (`find_nodes`,
  `describe`, `walk`, `path`, `what_happens`) is already exposed as five MCP
  tools in `mcp_server.py`. These are the chat agent's tools. Do not write a
  second set.

The hard constraint is the one CLAUDE.md builds everything else around:
**the agent must not put ungrounded model text into the graph.** Chat output is
model prose. It is useful for *navigating* and *interrogating* the graph, and it
is legitimate input when the human confirms it — but a conversational turn is
not evidence on its own. This is the same boundary task 0028 drew when it
excluded LLM-written prose from vault pages, and it is drawn in the same place
here.

## Acceptance Criteria

- [ ] A chat panel in the browser UI, alongside the existing views rather than
      replacing them. The graph stays the primary surface.
- [ ] Backed by a Pydantic AI `Agent` built via `llm.py::build_model()`, so
      provider configuration and Logfire instrumentation are inherited. No
      direct provider SDK calls.
- [ ] The agent's tools are the existing `query.py` functions. Reuse
      `mcp_server.py`'s tool definitions/descriptions where practical rather
      than duplicating them — two divergent descriptions of the same tool is a
      real maintenance trap.
- [ ] Answers are **grounded and cite nodes**. When the agent asserts something
      about the process it names the node ids it drew from, and those are
      clickable — selecting the node in the graph, reusing the existing
      selection path from tasks 0026/0027.
- [ ] The agent answers "I don't know / that isn't in the graph" when the graph
      does not support an answer, rather than filling the gap from general
      knowledge. An agent that confidently invents a process step is the exact
      failure mode CLAUDE.md calls worse than having no graph. Cover this with
      a test asking about something absent from the fixture.
- [ ] The agent can ask the *user* clarifying questions, and those exchanges are
      visible as such in the transcript.
- [ ] Nothing the agent says is written to the graph without explicit human
      confirmation. A confirmed answer is written as human-asserted evidence,
      reusing the mechanism from task 0033 — do not invent a second evidence
      kind here.
- [ ] Chat is available only when the write/interactive mode is enabled, on the
      same opt-in flag as 0033's write path — `serve` stays read-only and
      inert by default.
- [ ] Streaming responses, or at minimum a visible pending state. A silent
      multi-second wait with no feedback reads as broken.
- [ ] Tests run offline with a fake agent, following the existing
      `FakeExtractionProvider`/`FakeAdjudicator` pattern. No test may require a
      live provider or a network call.
- [ ] `uv run pytest`, `uv run ruff check .`, `uv run ruff format --check .` pass

## Notes

Depends on 0033 for the write path and the human-asserted evidence mechanism.
The read-only half (ask questions, get grounded answers, click through to nodes)
does not, and is worth landing first if 0033 slips — it is independently useful
and it is the lower-risk half.

Conversation state: decide deliberately whether transcripts persist and where.
Recommendation is in-memory per session for this task, because persisting
transcripts raises retention questions that a local single-tenant tool should
not answer by accident. If they do persist, they are not graph nodes — the graph
holds process facts, not conversation logs, and `log.md` (task 0028) is the
existing place for "what happened to this graph".

Out of scope: the agent autonomously mutating the graph without confirmation,
multi-user or shared sessions, and voice/file upload into the chat. Ingestion
already has its own CLI path and does not need a second one here.
