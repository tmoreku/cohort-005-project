import { describe, it, expect, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";
import { RefundStatus, UserRole } from "~/db/schema";
import {
  getRefundEligibility,
  raiseRefundRequest,
} from "./refunds.server";
import {
  buySingleSeat,
  buyTeamSeats,
  claimSeat,
  findEnrollment,
  SEAT_ON_HOLD_MESSAGE,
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
  it("cannot raise a request once someone else has claimed a Seat", () => {
    const { purchase, seats } = buyTeam(5);
    expect(claimSeat(db, seats[0].code!, cara, "US").ok).toBe(true);

    const result = raiseRefundRequest(db, purchase.id, ben, "We changed our minds.");
    expect(result.ok).toBe(false);
  });

  it("freezes claiming while a request is Open", () => {
    const { purchase, seats } = buyTeam(5);
    raise(purchase.id, ben);

    expect(claimSeat(db, seats[0].code!, cara, "US")).toEqual({
      ok: false,
      error: SEAT_ON_HOLD_MESSAGE,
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
