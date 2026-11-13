import { useRef, useEffect, useState } from "react";
import { useFetcher } from "react-router";
import { toast } from "sonner";
import { z } from "zod";
import type { Route } from "./+types/settings";
import { getCurrentUserId } from "~/lib/session";
import { parseFormData } from "~/lib/validation";
import { Card, CardContent, CardHeader } from "~/components/ui/card";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import {
  UserRole,
  RefundStatus,
  users,
  courses,
  purchases,
  refunds,
  seats,
} from "~/db/schema";
import { AlertTriangle } from "lucide-react";
import { data, isRouteErrorResponse, Link } from "react-router";
import { db } from "~/db";
import { count, desc, eq } from "drizzle-orm";
import { formatPrice } from "~/lib/utils";
import { getRefundEligibility } from "~/lib/refunds.server";

const settingsSchema = z.object({
  name: z.string().trim().min(1, "Name cannot be empty."),
  bio: z.string().trim().optional(),
});

export function meta() {
  return [
    { title: "Settings — Cadence" },
    { name: "description", content: "Edit your profile details" },
  ];
}

export async function loader({ request }: Route.LoaderArgs) {
  const currentUserId = await getCurrentUserId(request);

  if (!currentUserId) {
    throw data("Select a user from the DevUI panel to edit your details.", {
      status: 401,
    });
  }

  const currentUser = db
    .select()
    .from(users)
    .where(eq(users.id, currentUserId))
    .get();

  if (!currentUser) {
    throw data("User not found.", { status: 404 });
  }

  // Every Purchase this person made, newest first, with its latest Refund
  // Request. A Refund Request is always raised on one named Purchase.
  const myPurchases = db
    .select({
      id: purchases.id,
      courseTitle: courses.title,
      courseSlug: courses.slug,
      amountPaid: purchases.amountPaid,
      purchasedAt: purchases.createdAt,
    })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(eq(purchases.userId, currentUserId))
    .orderBy(desc(purchases.createdAt))
    .all()
    .map((purchase) => {
      const seatCount =
        db
          .select({ count: count() })
          .from(seats)
          .where(eq(seats.purchaseId, purchase.id))
          .get()?.count ?? 0;

      const latestRequest =
        db
          .select({
            id: refunds.id,
            status: refunds.status,
            reason: refunds.reason,
            refundableAmount: refunds.refundableAmount,
            amountRefunded: refunds.amountRefunded,
            requestedAt: refunds.requestedAt,
            resolvedAt: refunds.resolvedAt,
          })
          .from(refunds)
          .where(eq(refunds.purchaseId, purchase.id))
          .orderBy(desc(refunds.requestedAt), desc(refunds.id))
          .get() ?? null;

      const eligibility = getRefundEligibility(db, purchase.id);

      return {
        ...purchase,
        seatCount,
        latestRequest,
        refundOffer: eligibility.eligible
          ? {
              amount: eligibility.refundableAmount,
              lastDayInWindow: eligibility.lastDayInWindow,
            }
          : null,
      };
    });

  return {
    user: {
      id: currentUser.id,
      name: currentUser.name,
      email: currentUser.email,
      bio: currentUser.bio,
      role: currentUser.role,
    },
    purchases: myPurchases,
  };
}

export async function action({ request }: Route.ActionArgs) {
  const currentUserId = await getCurrentUserId(request);

  if (!currentUserId) {
    throw data("You must be logged in.", { status: 401 });
  }

  const currentUser = db
    .select()
    .from(users)
    .where(eq(users.id, currentUserId))
    .get();
  if (!currentUser) {
    throw data("User not found.", { status: 404 });
  }

  const formData = await request.formData();
  const parsed = parseFormData(formData, settingsSchema);

  if (!parsed.success) {
    return data({ errors: parsed.errors }, { status: 400 });
  }

  const { name, bio } = parsed.data;

  db
    .update(users)
    .set({ name, email: currentUser.email, bio: bio || null })
    .where(eq(users.id, currentUser.id))
    .returning()
    .get();
  return { success: true };
}

export default function Settings({ loaderData }: Route.ComponentProps) {
  const { user, purchases } = loaderData;
  const fetcher = useFetcher();
  const nameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data?.success) {
      toast.success("Profile updated successfully.");
    }
    if (fetcher.state === "idle" && fetcher.data?.errors) {
      const firstError = Object.values(fetcher.data.errors)[0] as string | undefined;
      if (firstError) toast.error(firstError);
    }
  }, [fetcher.state, fetcher.data]);

  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      {/* Breadcrumb */}
      <nav className="mb-6 text-sm text-muted-foreground">
        <Link to="/" className="hover:text-foreground">
          Home
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">Settings</span>
      </nav>

      <div className="mb-8">
        <h1 className="text-3xl font-bold">Settings</h1>
        <p className="mt-1 text-muted-foreground">
          Update your profile details
        </p>
      </div>

      <Card className="max-w-md">
        <CardHeader>
          <h2 className="text-lg font-semibold">Profile</h2>
        </CardHeader>
        <CardContent>
          <fetcher.Form method="post" className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="name">Name</Label>
              <Input
                ref={nameInputRef}
                id="name"
                name="name"
                type="text"
                defaultValue={user.name}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                value={user.email}
                disabled
                className="text-muted-foreground"
              />
              <p className="text-xs text-muted-foreground">
                Email cannot be changed.
              </p>
            </div>
            {user.role === UserRole.Instructor && (
              <div className="space-y-2">
                <Label htmlFor="bio">Bio</Label>
                <Textarea
                  id="bio"
                  name="bio"
                  rows={4}
                  defaultValue={user.bio ?? ""}
                  placeholder="Tell students about yourself..."
                />
                <p className="text-xs text-muted-foreground">
                  Your bio is shown on your course pages.
                </p>
              </div>
            )}
            <Button
              type="submit"
              disabled={fetcher.state !== "idle"}
            >
              {fetcher.state !== "idle" ? "Saving..." : "Save Changes"}
            </Button>
          </fetcher.Form>
        </CardContent>
      </Card>

      {purchases.length > 0 && (
        <Card className="mt-8 max-w-2xl">
          <CardHeader>
            <h2 className="text-lg font-semibold">Purchases</h2>
            <p className="text-sm text-muted-foreground">
              You can ask for your money back on a purchase from here.
            </p>
          </CardHeader>
          <CardContent className="space-y-4">
            {purchases.map((purchase) => (
              <PurchaseRow key={purchase.id} purchase={purchase} />
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

type PurchaseRowData = Route.ComponentProps["loaderData"]["purchases"][number];

const REQUEST_BADGES: Record<RefundStatus, { label: string; className: string }> = {
  [RefundStatus.Open]: {
    label: "Refund requested",
    className:
      "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300",
  },
  [RefundStatus.Approved]: {
    label: "Refund approved",
    className:
      "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400",
  },
  [RefundStatus.Declined]: {
    label: "Refund declined",
    className: "bg-muted text-muted-foreground",
  },
};

function PurchaseRow({ purchase }: { purchase: PurchaseRowData }) {
  const request = purchase.latestRequest;
  const badge = request ? REQUEST_BADGES[request.status] : null;

  return (
    <div className="rounded-md border p-3">
      <div className="flex items-start justify-between gap-3">
        <Link
          to={`/courses/${purchase.courseSlug}`}
          className="font-medium hover:underline"
        >
          {purchase.courseTitle}
        </Link>
        {badge && (
          <span
            className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${badge.className}`}
          >
            {badge.label}
          </span>
        )}
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        {formatPrice(purchase.amountPaid)}
        {purchase.seatCount > 1 && ` · ${purchase.seatCount} seats`} · bought{" "}
        {new Date(purchase.purchasedAt).toLocaleDateString()}
      </p>

      {request && (
        <div className="mt-2 text-sm">
          {request.status === RefundStatus.Approved &&
            request.amountRefunded !== null && (
              <p>
                We are returning {formatPrice(request.amountRefunded)} to the
                card you paid with.
              </p>
            )}
          {request.status === RefundStatus.Open && (
            <p className="text-muted-foreground">
              Raised {new Date(request.requestedAt).toLocaleDateString()} — we
              will email you when it has been reviewed.
            </p>
          )}
          {request.status === RefundStatus.Declined && request.resolvedAt && (
            <p className="text-muted-foreground">
              Declined {new Date(request.resolvedAt).toLocaleDateString()}.
            </p>
          )}
          <p className="mt-1 text-muted-foreground italic">
            &ldquo;{request.reason}&rdquo;
          </p>
        </div>
      )}

      {purchase.refundOffer && (
        <RequestRefund
          purchaseId={purchase.id}
          amount={purchase.refundOffer.amount}
          lastDayInWindow={purchase.refundOffer.lastDayInWindow}
        />
      )}
    </div>
  );
}

function RequestRefund({
  purchaseId,
  amount,
  lastDayInWindow,
}: {
  purchaseId: number;
  amount: number;
  lastDayInWindow: string;
}) {
  const fetcher = useFetcher<{ errors?: Record<string, string> }>();
  const [isFormOpen, setIsFormOpen] = useState(false);
  const isSubmitting = fetcher.state !== "idle";

  useEffect(() => {
    const firstError = Object.values(fetcher.data?.errors ?? {})[0];
    if (fetcher.state === "idle" && firstError) {
      toast.error(firstError);
    }
  }, [fetcher.state, fetcher.data]);

  if (!isFormOpen) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="mt-2 px-0 text-muted-foreground"
        onClick={() => setIsFormOpen(true)}
      >
        Request a refund
      </Button>
    );
  }

  return (
    <div className="mt-3 border-t pt-3">
      <p className="mb-3 text-xs text-muted-foreground">
        We will send up to {formatPrice(amount)} back to the card you paid
        with, once someone has read your note. You can ask until{" "}
        {new Date(`${lastDayInWindow}T00:00:00`).toLocaleDateString()}. You keep
        your access while we review it.
      </p>
      <fetcher.Form
        method="post"
        action={`/purchases/${purchaseId}/refund`}
        className="space-y-2"
      >
        <Textarea
          name="reason"
          rows={3}
          required
          placeholder="What went wrong?"
        />
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={isSubmitting}>
            {isSubmitting ? "Sending..." : "Request a refund"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setIsFormOpen(false)}
          >
            Keep it
          </Button>
        </div>
      </fetcher.Form>
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred.";

  if (isRouteErrorResponse(error)) {
    if (error.status === 401) {
      title = "Sign in required";
      message =
        typeof error.data === "string"
          ? error.data
          : "Please select a user from the DevUI panel.";
    } else if (error.status === 404) {
      title = "User not found";
      message =
        typeof error.data === "string" ? error.data : "User not found.";
    } else {
      title = `Error ${error.status}`;
      message =
        typeof error.data === "string" ? error.data : error.statusText;
    }
  }

  return (
    <div className="flex min-h-[50vh] items-center justify-center p-6">
      <div className="text-center">
        <AlertTriangle className="mx-auto mb-4 size-12 text-muted-foreground" />
        <h1 className="mb-2 text-2xl font-bold">{title}</h1>
        <p className="mb-6 text-muted-foreground">{message}</p>
        <div className="flex items-center justify-center gap-3">
          <Link to="/">
            <Button>Go Home</Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
