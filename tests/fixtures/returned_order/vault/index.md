# Vault index

25 nodes across 9 node types.

## Needs attention

### Exceptions (2)
- [[exception-denial-email-skipped]] — Denial notification sometimes skipped
- [[exception-manual-reship-handoff]] — Manual reship handoff bottleneck

### Nodes without evidence (0)

## Process (1)
- [[process-returned-order]] — Handling a returned order

## ProcessStep (7)
- [[step-create-reship-order]] — Create replacement order
- [[step-inspect-item]] — Inspect returned item
- [[step-notify-denied]] — Notify customer of denial
- [[step-open-rma]] — Open RMA
- [[step-process-refund]] — Process refund
- [[step-record-decision]] — Record inspection decision
- [[step-send-label]] — Send shipping label

## Decision (1)
- [[decision-inspection-outcome]] — Inspection outcome

## Role (3)
- [[role-ops-lead]] — Ops Lead
- [[role-support]] — Support
- [[role-warehouse]] — Warehouse

## System (2)
- [[system-order-mgmt]] — Order Mgmt System
- [[system-returns-tracker]] — Returns Tracker

## DataObject (5)
- [[data-inspection-result]] — Inspection result (approved/denied + resolution)
- [[data-refund]] — Refund
- [[data-replacement-order]] — Replacement order
- [[data-return-request]] — Return request (RMA ticket)
- [[data-shipping-label]] — Prepaid shipping label

## Exception (2)
- [[exception-denial-email-skipped]] — Denial notification sometimes skipped
- [[exception-manual-reship-handoff]] — Manual reship handoff bottleneck

## Policy (1)
- [[policy-final-sale-if-worn]] — Final sale if worn

## Evidence (3)
- [[evidence-email-customer-complaint]] — Customer emails support about a wrong-size jacket; support (Dave) logs an RMA, sends a prepaid label, and explains the inspection + final-sale-if-worn policy.
- [[evidence-email-warehouse-escalation]] — Warehouse (Priya) inspects a returned item, approves it, and flags that reship requires an ops handoff she can't do herself; also describes a second, denied return.
- [[evidence-interview-ops-lead]] — Ops lead (Marcus) walks through the end-to-end returns process: RMA logging, label, inspection, approve/deny decision, reship/refund, and the denial notification.
