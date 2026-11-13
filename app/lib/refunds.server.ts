import { and, count, eq, inArray, ne, sql } from "drizzle-orm";
import {
  courses,
  lessonProgress,
  lessons,
  modules,
  purchases,
  refunds,
  seats,
  users,
  videoWatchEvents,
  LessonProgressStatus,
  RefundStatus,
} from "~/db/schema";
import { getDiscountForCountry } from "~/lib/ppp";
import { formatPrice } from "~/lib/utils";
import type { Db } from "~/lib/seats.server";

// ─── Refund Requests ───
// Raising, reviewing and resolving Refund Requests. The language follows
// GLOSSARY.md; why approval voids Seats is in
// docs/adr/0001-refund-approval-voids-seats.md.
//
// What happens to the Refund after approval (Issued, Returned, Failed) is not
// handled here yet.

export const REFUND_WINDOW_DAYS = 14;
export const MAX_WATCHED_SECONDS = 2 * 60 * 60;
export const MAX_COMPLETED_SHARE = 0.5;

// ─── Progress ───

export function getCourseLessonIds(db: Db, courseId: number): number[] {
  return db
    .select({ id: lessons.id })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(eq(modules.courseId, courseId))
    .all()
    .map((row) => row.id);
}

export type CourseProgress = {
  /** The furthest point reached in each lesson's video, added up. */
  secondsWatched: number;
  lessonsCompleted: number;
  lessonCount: number;
};

/**
 * How far someone has got through a course, as of now. Counts all of their
 * watching, including under a Purchase that was refunded earlier — otherwise
 * buy, watch, refund, repeat gets the course for free.
 */
export function getCourseProgress(
  db: Db,
  userId: number,
  courseId: number
): CourseProgress {
  const lessonIds = getCourseLessonIds(db, courseId);
  if (lessonIds.length === 0) {
    return { secondsWatched: 0, lessonsCompleted: 0, lessonCount: 0 };
  }

  const furthestPerLesson = db
    .select({ furthest: sql<number>`max(${videoWatchEvents.positionSeconds})` })
    .from(videoWatchEvents)
    .where(
      and(
        eq(videoWatchEvents.userId, userId),
        inArray(videoWatchEvents.lessonId, lessonIds)
      )
    )
    .groupBy(videoWatchEvents.lessonId)
    .all();

  const completed = db
    .select({ count: count() })
    .from(lessonProgress)
    .where(
      and(
        eq(lessonProgress.userId, userId),
        eq(lessonProgress.status, LessonProgressStatus.Completed),
        inArray(lessonProgress.lessonId, lessonIds)
      )
    )
    .get();

  return {
    secondsWatched: furthestPerLesson.reduce((total, row) => total + row.furthest, 0),
    lessonsCompleted: completed?.count ?? 0,
    lessonCount: lessonIds.length,
  };
}

// ─── Eligibility ───

// The window is counted in whole days, not hours — someone who buys at 23:00
// should still get the whole of their fourteenth day.
function calendarDay(when: Date): string {
  const month = String(when.getMonth() + 1).padStart(2, "0");
  const day = String(when.getDate()).padStart(2, "0");
  return `${when.getFullYear()}-${month}-${day}`;
}

export function lastDayOfWindow(purchasedAtIso: string): string {
  const deadline = new Date(purchasedAtIso);
  deadline.setDate(deadline.getDate() + REFUND_WINDOW_DAYS);
  return calendarDay(deadline);
}

function getPurchase(db: Db, purchaseId: number) {
  return db.select().from(purchases).where(eq(purchases.id, purchaseId)).get();
}

function getSeatsForPurchase(db: Db, purchaseId: number) {
  return db.select().from(seats).where(eq(seats.purchaseId, purchaseId)).all();
}

/**
 * The most a Refund Request on this Purchase can return: what the Buyer paid
 * if they bought at a purchasing-power price, otherwise the list price of the
 * Seats on the Purchase.
 */
export function getRefundableAmount(db: Db, purchaseId: number): number {
  const purchase = getPurchase(db, purchaseId);
  if (!purchase) return 0;

  if (getDiscountForCountry(purchase.country) > 0) return purchase.amountPaid;

  const course = db
    .select({ price: courses.price })
    .from(courses)
    .where(eq(courses.id, purchase.courseId))
    .get();
  const seatCount = Math.max(1, getSeatsForPurchase(db, purchaseId).length);

  return (course?.price ?? 0) * seatCount;
}

function isClaimedBySomeoneElse(
  seat: typeof seats.$inferSelect,
  buyerId: number
) {
  return seat.claimedByUserId !== null && seat.claimedByUserId !== buyerId;
}

export type RefundEligibility =
  | { eligible: true; refundableAmount: number; lastDayInWindow: string }
  | { eligible: false; status: 403 | 404 | 409; reason: string };

/** Whether the Buyer may raise a Refund Request on this Purchase today. */
export function getRefundEligibility(
  db: Db,
  purchaseId: number,
  now: Date = new Date()
): RefundEligibility {
  const purchase = getPurchase(db, purchaseId);
  if (!purchase) return { eligible: false, status: 404, reason: "Purchase not found." };

  const earlier = db
    .select({ status: refunds.status })
    .from(refunds)
    .where(
      and(eq(refunds.purchaseId, purchaseId), ne(refunds.status, RefundStatus.Declined))
    )
    .get();

  if (earlier?.status === RefundStatus.Open) {
    return { eligible: false, status: 409, reason: "You already have a request open on this purchase." };
  }
  if (earlier?.status === RefundStatus.Approved) {
    return { eligible: false, status: 409, reason: "This purchase has already been refunded." };
  }

  const purchaseSeats = getSeatsForPurchase(db, purchaseId);
  if (purchaseSeats.some((seat) => isClaimedBySomeoneElse(seat, purchase.userId))) {
    return {
      eligible: false,
      status: 403,
      reason: "Someone else has claimed a seat on this purchase, so it cannot be refunded.",
    };
  }

  const lastDay = lastDayOfWindow(purchase.createdAt);
  if (calendarDay(now) > lastDay) {
    return { eligible: false, status: 403, reason: `The ${REFUND_WINDOW_DAYS}-day window has closed.` };
  }

  const progress = getCourseProgress(db, purchase.userId, purchase.courseId);

  if (
    progress.lessonCount > 0 &&
    progress.lessonsCompleted / progress.lessonCount >= MAX_COMPLETED_SHARE
  ) {
    return { eligible: false, status: 403, reason: "You have completed too much of this course to cancel it." };
  }

  if (progress.secondsWatched >= MAX_WATCHED_SECONDS) {
    return { eligible: false, status: 403, reason: "You have watched too much of this course to cancel it." };
  }

  return {
    eligible: true,
    refundableAmount: getRefundableAmount(db, purchaseId),
    lastDayInWindow: lastDay,
  };
}

// ─── Raising ───

export type RaiseRefundRequestResult =
  | { ok: true; refundRequest: typeof refunds.$inferSelect }
  | { ok: false; status: 403 | 404 | 409; error: string };

export function raiseRefundRequest(
  db: Db,
  purchaseId: number,
  buyerId: number,
  reason: string,
  now: Date = new Date()
): RaiseRefundRequestResult {
  return db.transaction((tx) => {
    const purchase = getPurchase(tx, purchaseId);
    if (!purchase || purchase.userId !== buyerId) {
      return { ok: false, status: 404, error: "Purchase not found." };
    }

    const eligibility = getRefundEligibility(tx, purchaseId, now);
    if (!eligibility.eligible) {
      return { ok: false, status: eligibility.status, error: eligibility.reason };
    }

    const refundRequest = tx
      .insert(refunds)
      .values({
        purchaseId,
        status: RefundStatus.Open,
        reason,
        refundableAmount: eligibility.refundableAmount,
        requestedAt: now.toISOString(),
      })
      .returning()
      .get();

    return { ok: true, refundRequest };
  });
}

// ─── Emails ───
// There is no mail transport wired up yet, so the built messages go to the
// server log.

export function buildRefundRequestEmail(input: {
  buyerName: string;
  buyerEmail: string;
  courseTitle: string;
  amount: number;
}) {
  return {
    to: input.buyerEmail,
    subject: `Refund requested — ${input.courseTitle}`,
    body: [
      `Hi ${input.buyerName},`,
      "",
      `We have your refund request for "${input.courseTitle}".`,
      `The refund is for ${formatPrice(input.amount)}, the amount you paid.`,
      "",
      "Our team reviews every refund request by hand. You do not need to do anything else — we will email you again when it is done.",
      "",
      "— The Cadence team",
    ].join("\n"),
  };
}

export function logEmail(email: { to: string; subject: string; body: string }) {
  console.log(`[email] to=${email.to} subject=${email.subject}\n${email.body}`);
}

export function getBuyerAndCourse(db: Db, purchaseId: number) {
  return db
    .select({
      buyerName: users.name,
      buyerEmail: users.email,
      courseTitle: courses.title,
    })
    .from(purchases)
    .innerJoin(users, eq(purchases.userId, users.id))
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(eq(purchases.id, purchaseId))
    .get();
}
