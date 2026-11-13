# Approving a Refund Request voids every Seat on the Purchase

Every Purchase has Seats, including a Purchase of one Seat, which its Buyer claims the moment they pay. Every Enrollment is held through the Seat it was claimed from. When a Reviewer approves a Refund Request, every Seat on that Purchase is Voided and the Enrollments held through them are deleted, at that moment. We chose approval over the moment the money is Returned so that someone doesn't keep the course after we've agreed to give the money back, and over the moment the request is raised so that a Declined Buyer loses nothing. The Student's progress (watch history, lesson progress, quiz attempts) is kept, so the evidence behind the decision survives and a returning Buyer picks up where they left off. While a request is Open, no further Seats on the Purchase can be claimed, so a Reviewer never has to take access away from someone other than the Buyer.

## Considered Options

- **Delete "the Buyer's enrollment for the course" on approval, with no link from an Enrollment to its Seat.** Rejected: a Buyer can hold a one-Seat Purchase and a team Purchase of the same course, and refunding the team Purchase would wrongly end the access they paid for separately.
- **Seat rows only for team Purchases, with a one-Seat Purchase linked straight to its Enrollment.** Rejected: approval would need two code paths, and the rule "claimed by someone other than the Buyer" would have to be checked in two places.
- **Flag Enrollments as revoked instead of deleting them.** Rejected: every enrollment query (access, analytics, student lists, the "already enrolled" checks) would have to filter the flag, and missing one would quietly give a refunded Buyer access again. The Voided Seat and the Approved Refund Request are the record.

## Consequences

- Enrollments that were created without a Purchase (seed data, ones created by hand) have no Seat, and a Refund can never end them.
- A refunded person who wants the course again makes a new Purchase or claims another Seat. Their old progress comes back.
