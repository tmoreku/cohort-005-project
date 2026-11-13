import { and, eq, isNull } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import * as schema from "~/db/schema";
import {
  enrollments,
  purchases,
  refunds,
  seats,
  RefundStatus,
} from "~/db/schema";

// ─── Seats ───
// A Seat is one person's place on a course, belonging to the Purchase that
// paid for it. See GLOSSARY.md and docs/adr/0001-refund-approval-voids-seats.md.
//
// Functions take the database as their first argument so tests can hand them
// an in-memory one. Positional parameters (project convention).

export type Db = BetterSQLite3Database<typeof schema>;

export const SEAT_ON_HOLD_MESSAGE =
  "This seat can't be claimed right now — check with the person who shared it.";
export const SEAT_VOIDED_MESSAGE = "This seat is no longer available.";
export const SEAT_ALREADY_CLAIMED_MESSAGE =
  "Someone has already claimed this seat.";
export const ALREADY_ENROLLED_MESSAGE = "You are already enrolled in this course.";
export const SEAT_COUNTRY_MESSAGE =
  "This seat can only be claimed from the same country as the person who bought it.";

export function findEnrollment(db: Db, userId: number, courseId: number) {
  return db
    .select()
    .from(enrollments)
    .where(
      and(eq(enrollments.userId, userId), eq(enrollments.courseId, courseId))
    )
    .get();
}

export function getSeatByCode(db: Db, code: string) {
  return db.select().from(seats).where(eq(seats.code, code)).get();
}

export function hasOpenRefundRequest(db: Db, purchaseId: number) {
  return !!db
    .select({ id: refunds.id })
    .from(refunds)
    .where(
      and(eq(refunds.purchaseId, purchaseId), eq(refunds.status, RefundStatus.Open))
    )
    .get();
}

/**
 * Why this person cannot claim this Seat right now, or null if they can.
 * Checked in order: a Voided Seat is gone for good, so say that before
 * anything else.
 */
export function getSeatClaimBlock(
  db: Db,
  seat: typeof seats.$inferSelect,
  userId: number,
  userCountry: string | null
): string | null {
  if (seat.voidedAt !== null) return SEAT_VOIDED_MESSAGE;
  if (seat.claimedByUserId !== null) return SEAT_ALREADY_CLAIMED_MESSAGE;

  // Claiming is frozen while the Purchase has an Open Refund Request. The
  // message does not mention the request: that is between the Buyer and us.
  if (hasOpenRefundRequest(db, seat.purchaseId)) return SEAT_ON_HOLD_MESSAGE;

  if (findEnrollment(db, userId, seat.courseId)) return ALREADY_ENROLLED_MESSAGE;

  const purchase = db
    .select({ country: purchases.country })
    .from(purchases)
    .where(eq(purchases.id, seat.purchaseId))
    .get();

  if (purchase?.country && purchase.country !== (userCountry ?? "")) {
    return SEAT_COUNTRY_MESSAGE;
  }

  return null;
}

export type ClaimSeatResult =
  | { ok: true; enrollment: typeof enrollments.$inferSelect }
  | { ok: false; error: string };

/** Claim a shared Seat through its Seat Link, and enroll the claimer. */
export function claimSeat(
  db: Db,
  code: string,
  userId: number,
  userCountry: string | null,
  now: Date = new Date()
): ClaimSeatResult {
  return db.transaction((tx) => {
    const seat = getSeatByCode(tx, code);
    if (!seat) return { ok: false, error: "Seat not found." };

    const block = getSeatClaimBlock(tx, seat, userId, userCountry);
    if (block) return { ok: false, error: block };

    const claimedAt = now.toISOString();
    const claimed = tx
      .update(seats)
      .set({ claimedByUserId: userId, claimedAt })
      .where(
        and(
          eq(seats.id, seat.id),
          isNull(seats.claimedByUserId),
          isNull(seats.voidedAt)
        )
      )
      .returning()
      .get();

    if (!claimed) return { ok: false, error: SEAT_ALREADY_CLAIMED_MESSAGE };

    const enrollment = tx
      .insert(enrollments)
      .values({
        userId,
        courseId: seat.courseId,
        seatId: seat.id,
        enrolledAt: claimedAt,
      })
      .returning()
      .get();

    return { ok: true, enrollment };
  });
}

/**
 * A Purchase of one Seat: the Buyer claims it the moment they pay, and holds
 * their Enrollment through it.
 */
export function buySingleSeat(
  db: Db,
  userId: number,
  courseId: number,
  amountPaid: number,
  country: string | null,
  now: Date = new Date()
) {
  return db.transaction((tx) => {
    const at = now.toISOString();
    const purchase = tx
      .insert(purchases)
      .values({ userId, courseId, amountPaid, country, createdAt: at })
      .returning()
      .get();

    const seat = tx
      .insert(seats)
      .values({
        purchaseId: purchase.id,
        courseId,
        claimedByUserId: userId,
        claimedAt: at,
        createdAt: at,
      })
      .returning()
      .get();

    const enrollment = tx
      .insert(enrollments)
      .values({ userId, courseId, seatId: seat.id, enrolledAt: at })
      .returning()
      .get();

    return { purchase, seat, enrollment };
  });
}

/**
 * A Purchase of several Seats, handed out through the Buyer's Team. Nobody is
 * enrolled until a Seat is claimed through its Seat Link.
 */
export function buyTeamSeats(
  db: Db,
  userId: number,
  teamId: number,
  courseId: number,
  amountPaid: number,
  country: string | null,
  quantity: number,
  makeCode: () => string,
  now: Date = new Date()
) {
  return db.transaction((tx) => {
    const at = now.toISOString();
    const purchase = tx
      .insert(purchases)
      .values({ userId, courseId, amountPaid, country, createdAt: at })
      .returning()
      .get();

    const teamSeats = tx
      .insert(seats)
      .values(
        Array.from({ length: quantity }, () => ({
          purchaseId: purchase.id,
          courseId,
          teamId,
          code: makeCode(),
          createdAt: at,
        }))
      )
      .returning()
      .all();

    return { purchase, seats: teamSeats };
  });
}
