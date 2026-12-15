# From an emailed PO to the first production count

## Who does what

1. **Sales** opens Ping's order alert. Check unfamiliar senders before extraction. Compare the PO against the original email and attachment. Confirm the delivery date, quantities and any flagged differences. Each emailed PO needs this check, including high-confidence extractions.
2. **Design** reviews the drawing, revision, routing and material requirements. Check any suggested previous design against the new PO before reusing it.
3. **Stores** opens **Materials → Shortages and purchases** from the purchase alert. Check the supplier and quantity. If the supplier is missing, link one to the material in Settings and select it on the draft. Choose **Approve purchase**, place the order with the supplier through the usual purchasing channel, then choose **Mark as sent**. This records the decision and placement together. The app does not transmit a supplier order.
4. **Stores** records the quantity actually received. A receipt closes that purchase request. If the delivery is short, Ping rechecks stock and proposes the remaining balance. Check whether the supplier has a backorder before approving a second purchase. When enough stock is available the workflow checks and reserves it again. Allow at least one 15-second check interval and time for the workers.
5. **Planning** reviews capacity, the proposed finish date and conflicts. After approval, Ping rechecks stock and capacity and locks the machine slots. A changed plan may need another decision.
6. **Sales** opens **Review customer reply**. Compare the recipient, quantities and promised date with the approved plan. Choose **Approve and send by Gmail**. If Google cannot confirm the send, check Sent and the mailbox status before retrying. A draft or uncertain send keeps production on hold. A decline or counter-offer does not release work.
7. **Production** checks the released job on the floor. The Orders production view includes released jobs awaiting their first count. Positive output or a completed slot moves the order to **In production**. A zero count alone does not start the order. The app schedules work and records output. Operators remain responsible for starting physical machines.

## Acceptance checks before switching to live orders

Use a staging mailbox, a controlled customer address and a separate database. Keep the API and all workers on the same release. Verify the [shared Gmail setup](google-mail.md), machine assignments, shift calendar, supplier links, stock, department permissions and [backup restore](RUNBOOK.md).

| Check | Expected result |
|---|---|
| Process the same Gmail message twice | One intake for the same attachment. Sales can open the PO from the alert. |
| Email body and attachment disagree | Sales sees the conflict before design. |
| An order needs 10 units with zero stock | The PO stays open. Stores sees a draft for 10 and cannot receive the draft directly. |
| Only 7 arrive, then the other 3 | Review a proposal for 3. Once the remaining stock arrives, verify the reservation and plan. |
| A slot comes due before the reply is sent | The reserved slot stays off the active machine queue. Revisit the plan if the scheduled window has passed. |
| Disconnect Gmail before approving the message | No manual sent override in Gmail mode. Reconnect and check the recipient again. |
| Send an approved reply | Check the original thread when available, one sent message, and release of the correct order. |
| Late job with output | Both quick-view counts include it. Select In production and tick Late risk only to see their intersection. |
| Check a fully busy machine and a physical count | The drawer shows 100%. In Cycle count type part of a material name or code, then select the matching record. |

For an existing installation, review locked jobs with pending replies before switching versions. Confirm actual work and any prior external correspondence with Sales to avoid duplicate messages. Do not reseed live data.
