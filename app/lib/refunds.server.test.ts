import { describe, it, expect, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";
import { RefundStatus, UserRole } from "~/db/schema";
import {
  approveRefundRequest,
  countOpenRefundRequests,
  declineRefundRequest,
  getRefundEligibility,
  listRefundRequests,
  raiseRefundRequest,
} from "./refunds.server";
import {
  buySingleSeat,
  buyTeamSeats,
  claimSeat,
  findEnrollment,
  SEAT_ON_HOLD_MESSAGE,
  SEAT_VOIDED_MESSAGE,
} from "./seats.server";

vi.spyOn(console, "log").mockImplementation(() => {});

// The cast follows the grilling: Ana buys for herself; Ben is a team lead who
// buys Seats for Cara and Dev; Rita is the Reviewer.

const PRICE = 7900;

let db: ReturnType<typeof createTestDb>;
let courseId: number;
let ana: number;
let ben: number;
let cara: number;
let rita: number;
let teamId: number;
let lessonId: number;
let codes: number;

function addUser(name: string, role = UserRole.Student) {
  return db
    .insert(schema.users)
    .values({ name, email: `${name.toLowerCase()}@example.com`, role })
    .returning()
    .get().id;
}

function teamFor(userId: number) {
  const team = db.insert(schema.teams).values({}).returning().get();
  db.insert(schema.teamMembers)
    .values({ teamId: team.id, userId, role: schema.TeamMemberRole.Admin })
    .run();
  return team.id;
}

function nextCode() {
  codes += 1;
  return `SEAT-${codes}`;
}

function buyTeam(quantity: number) {
  return buyTeamSeats(db, ben, teamId, courseId, PRICE * quantity, "US", quantity, nextCode);
}

function raise(purchaseId: number, buyerId: number) {
  const result = raiseRefundRequest(db, purchaseId, buyerId, "It was not for me after all.");
  if (!result.ok) throw new Error(result.error);
  return result.refundRequest;
}

function seatsOf(purchaseId: number) {
  return db
    .select()
    .from(schema.seats)
    .where(eq(schema.seats.purchaseId, purchaseId))
    .all();
}

beforeEach(() => {
  db = createTestDb();
  const base = seedBaseData(db);
  courseId = base.course.id;
  db.update(schema.courses)
    .set({ price: PRICE })
    .where(eq(schema.courses.id, courseId))
    .run();

  const mod = db
    .insert(schema.modules)
    .values({ courseId, title: "Module", position: 1 })
    .returning()
    .get();
  lessonId = db
    .insert(schema.lessons)
    .values({ moduleId: mod.id, title: "Lesson", position: 1 })
    .returning()
    .get().id;
  db.insert(schema.lessons)
    .values({ moduleId: mod.id, title: "Lesson 2", position: 2 })
    .run();

  ana = addUser("Ana");
  ben = addUser("Ben");
  cara = addUser("Cara");
  rita = addUser("Rita", UserRole.Admin);
  teamId = teamFor(ben);
  codes = 0;
});

describe("Ana buys one Seat for herself", () => {
  it("gives her a Seat she claimed when she paid, and an Enrollment held through it", () => {
    const { seat, enrollment } = buySingleSeat(db, ana, courseId, PRICE, "US");

    expect(seat.claimedByUserId).toBe(ana);
    expect(seat.code).toBeNull();
    expect(enrollment.seatId).toBe(seat.id);
  });

  it("can be refunded: approval voids her Seat, ends her Enrollment and keeps her progress", () => {
    const { purchase } = buySingleSeat(db, ana, courseId, PRICE, "US");
    db.insert(schema.videoWatchEvents)
      .values({ userId: ana, lessonId, eventType: "progress", positionSeconds: 300 })
      .run();

    const request = raise(purchase.id, ana);
    expect(request.status).toBe(RefundStatus.Open);
    expect(request.refundableAmount).toBe(PRICE);

    const result = approveRefundRequest(db, request.id, rita, PRICE);

    expect(result.ok).toBe(true);
    expect(seatsOf(purchase.id).every((seat) => seat.voidedAt !== null)).toBe(true);
    expect(findEnrollment(db, ana, courseId)).toBeUndefined();
    expect(
      db.select().from(schema.videoWatchEvents).where(eq(schema.videoWatchEvents.userId, ana)).all()
    ).toHaveLength(1);
  });

  it("keeps her access while the request is Open, and after it is Declined", () => {
    const { purchase } = buySingleSeat(db, ana, courseId, PRICE, "US");
    const request = raise(purchase.id, ana);

    expect(findEnrollment(db, ana, courseId)).toBeDefined();

    declineRefundRequest(db, request.id, rita);

    expect(findEnrollment(db, ana, courseId)).toBeDefined();
    expect(seatsOf(purchase.id)[0].voidedAt).toBeNull();
  });

  it("can buy again after a Refund, and her earlier watching still counts", () => {
    const first = buySingleSeat(db, ana, courseId, PRICE, "US");
    approveRefundRequest(db, raise(first.purchase.id, ana).id, rita, PRICE);

    // Watched under the refunded Purchase.
    db.insert(schema.videoWatchEvents)
      .values({ userId: ana, lessonId, eventType: "progress", positionSeconds: 2 * 60 * 60 })
      .run();

    const second = buySingleSeat(db, ana, courseId, PRICE, "US");
    expect(findEnrollment(db, ana, courseId)?.seatId).toBe(second.seat.id);

    const eligibility = getRefundEligibility(db, second.purchase.id);
    expect(eligibility.eligible).toBe(false);
  });
});

describe("Refundable Amount", () => {
  it("is what the Buyer paid at a purchasing-power price", () => {
    const { purchase } = buySingleSeat(db, ana, courseId, 2500, "IN");
    expect(raise(purchase.id, ana).refundableAmount).toBe(2500);
  });

  it("is the list price of every Seat on a team Purchase", () => {
    const { purchase } = buyTeam(5);
    expect(raise(purchase.id, ben).refundableAmount).toBe(PRICE * 5);
  });
});

describe("Ben buys Seats for his team", () => {
  it("voids every unclaimed Seat on approval, so the Seat Links stop working", () => {
    const { purchase, seats } = buyTeam(5);
    approveRefundRequest(db, raise(purchase.id, ben).id, rita, PRICE * 5);

    const result = claimSeat(db, seats[0].code!, cara, "US");
    expect(result).toEqual({ ok: false, error: SEAT_VOIDED_MESSAGE });
  });

  it("cannot raise a request once someone else has claimed a Seat", () => {
    const { purchase, seats } = buyTeam(5);
    expect(claimSeat(db, seats[0].code!, cara, "US").ok).toBe(true);

    const result = raiseRefundRequest(db, purchase.id, ben, "We changed our minds.");
    expect(result.ok).toBe(false);
  });

  it("can be refunded when the only claimed Seat is his own, and loses that Enrollment", () => {
    const { purchase, seats } = buyTeam(5);
    expect(claimSeat(db, seats[0].code!, ben, "US").ok).toBe(true);

    const result = approveRefundRequest(db, raise(purchase.id, ben).id, rita, PRICE * 5);

    expect(result.ok).toBe(true);
    expect(findEnrollment(db, ben, courseId)).toBeUndefined();
  });

  it("freezes claiming while a request is Open, and unfreezes it if Declined", () => {
    const { purchase, seats } = buyTeam(5);
    const request = raise(purchase.id, ben);

    expect(claimSeat(db, seats[0].code!, cara, "US")).toEqual({
      ok: false,
      error: SEAT_ON_HOLD_MESSAGE,
    });

    declineRefundRequest(db, request.id, rita);

    expect(claimSeat(db, seats[0].code!, cara, "US").ok).toBe(true);
  });

  it("keeps the access Ben paid for separately when a different Purchase is refunded", () => {
    // P1: one Seat for himself. P2: five Seats for the team.
    const p1 = buySingleSeat(db, ben, courseId, PRICE, "US");
    const p2 = buyTeam(5);

    approveRefundRequest(db, raise(p2.purchase.id, ben).id, rita, PRICE * 5);

    expect(findEnrollment(db, ben, courseId)?.seatId).toBe(p1.seat.id);
    expect(seatsOf(p1.purchase.id)[0].voidedAt).toBeNull();
  });
});

describe("resolving a Refund Request", () => {
  let requestId: number;

  beforeEach(() => {
    const { purchase } = buySingleSeat(db, ana, courseId, PRICE, "US");
    requestId = raise(purchase.id, ana).id;
  });

  it("lets the Reviewer approve less than the Refundable Amount", () => {
    const result = approveRefundRequest(db, requestId, rita, 4000);
    expect(result.ok && result.refundRequest.amountRefunded).toBe(4000);
  });

  it("refuses zero and anything over the Refundable Amount", () => {
    expect(approveRefundRequest(db, requestId, rita, 0).ok).toBe(false);
    expect(approveRefundRequest(db, requestId, rita, PRICE + 1).ok).toBe(false);
    expect(findEnrollment(db, ana, courseId)).toBeDefined();
  });

  it("records who resolved it and when", () => {
    const result = declineRefundRequest(db, requestId, rita, new Date("2026-11-13T10:00:00Z"));
    expect(result.ok && result.refundRequest).toMatchObject({
      status: RefundStatus.Declined,
      resolvedByUserId: rita,
      resolvedAt: "2026-11-13T10:00:00.000Z",
      amountRefunded: null,
    });
  });

  it("lets only the first Reviewer resolve it", () => {
    expect(approveRefundRequest(db, requestId, rita, PRICE).ok).toBe(true);
    expect(declineRefundRequest(db, requestId, rita)).toMatchObject({ ok: false, status: 409 });
    expect(approveRefundRequest(db, requestId, rita, PRICE)).toMatchObject({ ok: false, status: 409 });
  });

  it("lists Open requests with progress, and moves them to Resolved", () => {
    db.insert(schema.videoWatchEvents)
      .values({ userId: ana, lessonId, eventType: "progress", positionSeconds: 600 })
      .run();

    const [open] = listRefundRequests(db, "open");
    expect(open).toMatchObject({
      buyerId: ana,
      seatCount: 1,
      progress: { secondsWatched: 600, lessonsCompleted: 0, lessonCount: 2 },
      previousRefunds: 0,
    });
    expect(countOpenRefundRequests(db)).toBe(1);

    approveRefundRequest(db, requestId, rita, PRICE);

    expect(listRefundRequests(db, "open")).toHaveLength(0);
    expect(listRefundRequests(db, "resolved")[0]).toMatchObject({
      status: RefundStatus.Approved,
      reviewerName: "Rita",
      amountRefunded: PRICE,
    });
  });
});

describe("raising a Refund Request", () => {
  it("refuses a second request while one is Open", () => {
    const { purchase } = buySingleSeat(db, ana, courseId, PRICE, "US");
    raise(purchase.id, ana);

    expect(raiseRefundRequest(db, purchase.id, ana, "Asking again please.")).toMatchObject({
      ok: false,
      status: 409,
    });
  });

  it("allows a new request after one is Declined", () => {
    const { purchase } = buySingleSeat(db, ana, courseId, PRICE, "US");
    declineRefundRequest(db, raise(purchase.id, ana).id, rita);

    expect(raiseRefundRequest(db, purchase.id, ana, "Asking again please.").ok).toBe(true);
  });

  it("refuses someone else's Purchase", () => {
    const { purchase } = buySingleSeat(db, ana, courseId, PRICE, "US");
    expect(raiseRefundRequest(db, purchase.id, ben, "Not mine to ask.")).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it("closes after fourteen whole days", () => {
    const bought = new Date(2026, 10, 1, 23, 0);
    const { purchase } = buySingleSeat(db, ana, courseId, PRICE, "US", bought);

    expect(getRefundEligibility(db, purchase.id, new Date(2026, 10, 15, 22, 0)).eligible).toBe(true);
    expect(getRefundEligibility(db, purchase.id, new Date(2026, 10, 16, 9, 0)).eligible).toBe(false);
  });
});
