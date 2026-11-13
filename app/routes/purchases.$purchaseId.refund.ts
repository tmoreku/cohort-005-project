import { data, redirect } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/purchases.$purchaseId.refund";
import { getCurrentUserId } from "~/lib/session";
import { db } from "~/db";
import { parseFormData, parseParams } from "~/lib/validation";
import {
  buildRefundRequestEmail,
  getBuyerAndCourse,
  logEmail,
  raiseRefundRequest,
} from "~/lib/refunds.server";

// A Buyer raises a Refund Request on one named Purchase, from /settings.

const refundParamsSchema = z.object({
  purchaseId: z.coerce.number().int().positive(),
});

const refundActionSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(10, "Tell us a little more about why you want to cancel.")
    .max(1000, "Please keep your reason under 1000 characters."),
});

export async function action({ params, request }: Route.ActionArgs) {
  const currentUserId = await getCurrentUserId(request);

  if (!currentUserId) {
    throw data("You must be logged in to cancel a purchase.", { status: 401 });
  }

  const { purchaseId } = parseParams(params, refundParamsSchema);

  const formData = await request.formData();
  const parsed = parseFormData(formData, refundActionSchema);

  if (!parsed.success) {
    return data({ errors: parsed.errors }, { status: 400 });
  }

  const result = raiseRefundRequest(
    db,
    purchaseId,
    currentUserId,
    parsed.data.reason
  );

  if (!result.ok) {
    return data({ errors: { form: result.error } }, { status: result.status });
  }

  const details = getBuyerAndCourse(db, purchaseId);
  if (details) {
    logEmail(
      buildRefundRequestEmail({
        ...details,
        amount: result.refundRequest.refundableAmount,
      })
    );
  }

  return redirect("/settings");
}
