# Cadence

An online course platform where people buy courses from instructors, and can ask for their money back.

## Language

### People

**Student**:
A person enrolled in a course.
_Avoid_: Learner

**Buyer**:
The person who made a Purchase. A Buyer is not necessarily a Student of the course they paid for.
_Avoid_: Customer, Student (when meaning the payer)

**Reviewer**:
The person who decides whether a Refund Request is approved or declined.

### Purchases

**Purchase**:
One payment for a course, covering either a single seat or several team seats.
_Avoid_: Order, Transaction

### Refunds

**Refund Request**:
A Buyer's ask, with a reason in their own words, to have the money for one Purchase returned. It is reviewed by hand and ends up approved or declined.
_Avoid_: Reversal, Chargeback, Pending Chargeback, Refund (for the ask itself)

**Refund**:
Money returned to the Buyer once their Refund Request has been approved, which may be less than they paid. A declined request produces no Refund.
_Avoid_: Reversal, Chargeback

**Pending Review**:
The state of a Refund Request that has been raised but not yet decided.
_Avoid_: Pending (on its own), Pending Chargeback, Open

**Approved**:
The outcome of a Refund Request where the Reviewer agrees to return the money.

**Declined**:
The outcome of a Refund Request where the Reviewer refuses to return the money.
_Avoid_: Rejected, Denied

**Resolved**:
A Refund Request that has been approved or declined, and so is no longer Pending Review. Resolution is final; asking again makes a new Refund Request.
_Avoid_: Closed, Done, Completed

### Refund Request lifecycle

```
Pending Review ──► Approved   (Resolved)
               └─► Declined   (Resolved)
```

A Refund Request starts Pending Review and is resolved exactly once, by a Reviewer. It cannot be withdrawn or reopened. An Approved request always has exactly one Refund of more than zero; a zero outcome is Declined.

### Refund lifecycle

**Issued**:
A Refund that has been sent to the payment provider but has not yet reached the Buyer.
_Avoid_: Processing, Initiated, Pending

**Returned**:
A Refund whose money has reached the Buyer.
_Avoid_: Completed, Settled, Paid

**Failed**:
A Refund the payment provider could not return to the Buyer.

```
Issued ──► Returned
   ▲   └─► Failed
   └──────────┘  (re-issued)
```

Only Returned is final. A Failed Refund is re-issued, not replaced, and the Buyer does not have to ask again.
