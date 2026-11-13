# Cadence

An online course platform where people buy courses from instructors, and can ask for their money back.

## Language

### People

**Student**:
A person who has claimed a Seat on a course, and so holds an Enrollment in it.
_Avoid_: Learner

**Buyer**:
The person who made a Purchase. A Buyer is a Student of the course only if they claimed one of its Seats.
_Avoid_: Customer, Student (when meaning the payer)

**Reviewer**:
An admin who decides whether a Refund Request is approved or declined. A course's instructor never reviews Refund Requests, not even for their own course.

### Purchases

**Purchase**:
One payment for one or more Seats on a course.
_Avoid_: Order, Transaction

**Seat**:
One person's place on a course, belonging to the Purchase that paid for it.
_Avoid_: Coupon, Licence

**Seat Link**:
The shareable link a Buyer sends so someone else can claim one of their Seats.
_Avoid_: Coupon, Coupon Code, Invite

**Team**:
The group a Buyer hands Seats out to. A Team is how Seats are shared, not what owns them.

**Claimed**:
A Seat that someone has taken. A Purchase of one Seat is claimed by its Buyer the moment they pay; the Seats on a larger Purchase are claimed through their Seat Links. A person who already holds an Enrollment in the course cannot claim another Seat on it.
_Avoid_: Redeemed

**Voided**:
A Seat that can no longer be claimed or used, because its Purchase was refunded.
_Avoid_: Cancelled, Revoked

**Enrollment**:
A Student's access to a course, held through the Seat they claimed. A person holds at most one Enrollment in a course, and loses it when that Seat is Voided.

### Refunds

**Refund Request**:
A Buyer's ask, with a reason in their own words, to have the money for one Purchase returned. It is reviewed by hand and ends up approved or declined.
_Avoid_: Reversal, Refund (for the ask itself)

**Refund**:
Money returned to the Buyer once their Refund Request has been approved, which may be less than they paid. A declined request produces no Refund.
_Avoid_: Reversal

**Refundable Amount**:
The most a Refund Request can return: what the Buyer paid if they bought at a purchasing-power price, otherwise the list price of the Seats on the Purchase. The Reviewer may approve less, never more.

**Open**:
The state of a Refund Request that has been raised but not yet decided.
_Avoid_: Pending, Pending Review, Requested

**Approved**:
The outcome of a Refund Request where the Reviewer agrees to return the money. The moment a request is Approved, every Seat on the Purchase is Voided, ending any Enrollment held through them. The Student's progress in the course is kept.

**Declined**:
The outcome of a Refund Request where the Reviewer refuses to return the money.
_Avoid_: Rejected, Denied

**Resolved**:
A Refund Request that has been approved or declined, and so is no longer Open. Resolution is final; asking again makes a new Refund Request.
_Avoid_: Closed, Done, Completed

### Refund Request lifecycle

```
Open ──► Approved   (Resolved)
     └─► Declined   (Resolved)
```

A Refund Request starts Open and is resolved exactly once, by a Reviewer. It cannot be withdrawn or reopened.

A Refund Request covers the whole Purchase, never some of its Seats. It cannot be raised while any Seat on the Purchase is claimed by someone other than the Buyer. While it is Open, no further Seats on the Purchase can be claimed, and anyone already holding one keeps their Enrollment. An Approved request always has exactly one Refund of more than zero; a zero outcome is Declined.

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
