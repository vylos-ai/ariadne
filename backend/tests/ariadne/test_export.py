"""Projections of the tree-over-DAG model to mermaid (task 0068).

The renderer task 0063 deleted drew `triggers` edges grouped into `owned_by`
subgraphs, and none of those exist any more. What comes back is shaped like
the model that replaced them: the tree is the flow, a branch's `outcome` is
the edge label, and an `exceptional` branch is drawn differently from the
happy path.

Asserted against the Phase 0 gold tree, because a projection that renders the
hand-built fixture correctly is the only kind of claim worth making here.
"""

from pathlib import Path

import pytest

from app.ariadne.export import to_mermaid, to_sequence
from app.ariadne.graph_store import InMemoryGraphStore, load_graph

FIXTURE_DIR = Path(__file__).parent.parent / "fixtures" / "returned_order"
GOLD_TREE_PATH = FIXTURE_DIR / "gold_tree.json"


@pytest.fixture
def gold() -> InMemoryGraphStore:
    store = InMemoryGraphStore()
    load_graph(store, GOLD_TREE_PATH)
    return store


def test_mermaid_draws_the_tree_as_the_flow(gold):
    """`then` is the flow; the DAG layer and provenance are not in it."""
    output = to_mermaid(gold)

    assert output.startswith("flowchart TD")
    # A step is a box, a decision is a diamond: the shape says which it is.
    assert 'step_open_rma["Open RMA"]' in output
    assert (
        'decision_item_passes_inspection{"Does the returned item pass inspection?"}'
        in output
    )
    assert "step_open_rma --> step_send_shipping_label" in output

    # The data DAG and the evidence are not control flow and never appear.
    for absent in ("data_tags_present", "role_warehouse", "evidence_", "reads"):
        assert absent not in output


def test_mermaid_labels_a_branch_with_its_outcome(gold):
    """The `outcome` on a `then` edge is the only thing that says which way."""
    output = to_mermaid(gold)

    assert (
        'decision_customer_resolution -->|"reship"| step_create_replacement_order'
        in output
    )
    assert 'decision_customer_resolution -->|"refund"| step_process_refund' in output


def test_mermaid_draws_an_exceptional_branch_differently(gold):
    """A deviation from the happy path must not look like the happy path."""
    output = to_mermaid(gold)

    # The failing inspection branch is flagged `exceptional` in the fixture.
    assert (
        'decision_item_passes_inspection -. "fail" .-> step_record_inspection_denied'
        in output
    )
    # ...and the passing one, which is not, keeps the solid arrow.
    assert (
        'decision_item_passes_inspection -->|"pass"| step_record_inspection_approved'
        in output
    )


def test_sequence_draws_a_steps_io_across_roles_and_systems(gold):
    """Lifelines are the `Role` and `System`; the messages are its data I/O."""
    output = to_sequence(gold, "step-create-replacement-order")

    assert output.startswith("sequenceDiagram")
    # The performer and the system it works in are both lifelines.
    assert 'participant role_ops as "Ops"' in output
    assert 'participant system_order_mgmt as "Order Mgmt System"' in output
    # A read comes *from* where the data is sourced...
    assert "system_order_mgmt->>role_ops: read Original order" in output
    # ...and a write goes *to* where it lands.
    assert "role_ops->>system_order_mgmt: write Replacement order" in output


def test_sequence_names_the_element_no_system_holds(gold):
    """A read whose chain terminates at a human is the finding, not a blank."""
    output = to_sequence(gold, "step-open-rma")

    # `data-received-size` is sourced only from the customer -- the reason
    # nobody in the source thread can say whose picking error it was.
    assert "role_customer->>role_support: read Received size" in output


def test_sequence_refuses_a_node_that_is_not_a_step(gold):
    """A decision has no I/O to sequence, and a silent empty diagram lies."""
    with pytest.raises(KeyError):
        to_sequence(gold, "decision-item-passes-inspection")
