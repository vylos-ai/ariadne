---
evidence_ids:
- evidence-email-warehouse-escalation
- evidence-interview-ops-lead
id: decision-inspection-outcome
properties:
  condition: Tags still on AND item unworn/undamaged -> approved; otherwise -> denied
  name: Inspection outcome
type: Decision
---

# decision-inspection-outcome

## part_of
- [[process-returned-order]]

## requires
- [[policy-final-sale-if-worn]]

## triggers
- [[step-inspect-item]]
- [[step-record-decision]]
