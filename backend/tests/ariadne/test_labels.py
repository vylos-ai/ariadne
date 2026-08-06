"""Tests for the shared label-matching rule used by resolution and eval.

The case that matters most here is the *absent* label. A node with no
resolvable label carries no evidence that it is the same entity as another
label-less node, and treating that absence as a match collapsed 22 distinct
ProcessStep nodes into one in the first live extraction run (task 0038).
"""

from app.ariadne.labels import _label_similarity, _labels_match, _node_label
from app.ariadne.schema import Node, NodeType


def test_two_empty_labels_do_not_match():
    assert _label_similarity("", "") == 0.0
    assert _labels_match("", "") is False


def test_whitespace_only_labels_do_not_match():
    assert _label_similarity("  ", "\t") == 0.0
    assert _labels_match("  ", "\t") is False


def test_empty_versus_non_empty_label_does_not_match():
    assert _label_similarity("", "Open RMA") == 0.0
    assert _labels_match("Open RMA", "") is False


def test_identical_non_empty_labels_still_match():
    assert _label_similarity("Open RMA", " open rma ") == 1.0
    assert _labels_match("Open RMA", "open RMA") is True


def test_node_label_is_empty_when_no_label_key_is_present():
    node = Node(
        id="step-a",
        type=NodeType.PROCESS_STEP,
        properties={"description": "somebody does something"},
    )
    assert _node_label(node) == ""
