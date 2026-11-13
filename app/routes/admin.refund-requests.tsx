import { useEffect } from "react";
import { useFetcher, useSearchParams } from "react-router";
import { toast } from "sonner";
import { z } from "zod";
import type { Route } from "./+types/admin.refund-requests";
import { getCurrentUserId } from "~/lib/session";
import { parseFormData } from "~/lib/validation";
import { RefundStatus, UserRole, users } from "~/db/schema";
import { db } from "~/db";
import { eq } from "drizzle-orm";
import { Card, CardContent, CardHeader } from "~/components/ui/card";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { AlertTriangle, ReceiptText } from "lucide-react";
import { data, isRouteErrorResponse, Link } from "react-router";
import { cn, daysSince, formatPrice } from "~/lib/utils";
import {
  MAX_WATCHED_SECONDS,
  approveRefundRequest,
  buildRefundResolutionEmail,
  declineRefundRequest,
  getBuyerAndCourse,
  listRefundRequests,
  logEmail,
  type RefundRequestView,
} from "~/lib/refunds.server";

// The Reviewer's screen. Only admins are Reviewers — a course's instructor
// never reviews Refund Requests, not even for their own course.

function requireReviewer(userId: number | null) {
  if (!userId) {
    throw data("Select a user from the DevUI panel.", { status: 401 });
  }

  const user = db.select().from(users).where(eq(users.id, userId)).get();
  if (!user || user.role !== UserRole.Admin) {
    throw data("Only admins can review refund requests.", { status: 403 });
  }

  return user;
}

const refundActionSchema = z.discriminatedUnion("intent", [
  z.object({
    intent: z.literal("approve"),
    refundId: z.coerce.number().int(),
    // Entered in dollars, stored in cents.
    amount: z.coerce
      .number({ message: "Enter the amount to refund." })
      .positive("The refund must be more than zero. To refund nothing, decline the request."),
  }),
  z.object({
    intent: z.literal("decline"),
    refundId: z.coerce.number().int(),
  }),
]);

export function meta() {
  return [
    { title: "Refund Requests — Cadence" },
    { name: "description", content: "Review refund requests" },
  ];
}

function parseView(value: string | null): RefundRequestView {
  return value === "resolved" ? "resolved" : "open";
}

export async function loader({ request }: Route.LoaderArgs) {
  requireReviewer(await getCurrentUserId(request));

  const view = parseView(new URL(request.url).searchParams.get("view"));

  return {
    view,
    refundRequests: listRefundRequests(db, view),
  };
}

export async function action({ request }: Route.ActionArgs) {
  const reviewer = requireReviewer(await getCurrentUserId(request));

  const formData = await request.formData();
  const parsed = parseFormData(formData, refundActionSchema);

  if (!parsed.success) {
    return data(
      { ok: false as const, error: Object.values(parsed.errors)[0] ?? "Invalid input." },
      { status: 400 }
    );
  }

  const result =
    parsed.data.intent === "approve"
      ? approveRefundRequest(
          db,
          parsed.data.refundId,
          reviewer.id,
          Math.round(parsed.data.amount * 100)
        )
      : declineRefundRequest(db, parsed.data.refundId, reviewer.id);

  if (!result.ok) {
    return data({ ok: false as const, error: result.error }, { status: result.status });
  }

  const { refundRequest } = result;
  const details = getBuyerAndCourse(db, refundRequest.purchaseId);
  if (details) {
    logEmail(
      refundRequest.status === RefundStatus.Approved
        ? buildRefundResolutionEmail({
            ...details,
            outcome: RefundStatus.Approved,
            amount: refundRequest.amountRefunded ?? 0,
          })
        : buildRefundResolutionEmail({ ...details, outcome: RefundStatus.Declined })
    );
  }

  return {
    ok: true as const,
    message:
      refundRequest.status === RefundStatus.Approved
        ? `Approved a refund of ${formatPrice(refundRequest.amountRefunded)}.`
        : "Declined the request.",
  };
}

function formatWatchTime(seconds: number) {
  const totalMinutes = Math.floor(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
}

type RefundRequestRow = Route.ComponentProps["loaderData"]["refundRequests"][number];

export default function AdminRefundRequests({ loaderData }: Route.ComponentProps) {
  const { view, refundRequests } = loaderData;
  const [, setSearchParams] = useSearchParams();

  return (
    <div className="mx-auto max-w-5xl p-6 lg:p-8">
      <nav className="mb-6 text-sm text-muted-foreground">
        <Link to="/" className="hover:text-foreground">
          Home
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">Refund Requests</span>
      </nav>

      <div className="mb-6">
        <h1 className="text-3xl font-bold">Refund Requests</h1>
        <p className="mt-1 text-muted-foreground">
          Approve or decline what buyers have asked for. Approving ends their
          access to the course straight away; their progress is kept.
        </p>
      </div>

      <div className="mb-6 flex gap-2">
        {(["open", "resolved"] as const).map((tab) => (
          <Button
            key={tab}
            variant={view === tab ? "default" : "outline"}
            size="sm"
            onClick={() => setSearchParams(tab === "open" ? {} : { view: tab })}
          >
            {tab === "open" ? "Open" : "Resolved"}
          </Button>
        ))}
      </div>

      {refundRequests.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 p-10 text-center text-muted-foreground">
            <ReceiptText className="size-8" />
            {view === "open"
              ? "No refund requests are waiting for review."
              : "No refund requests have been resolved yet."}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {refundRequests.map((refundRequest) => (
            <RefundRequestCard key={refundRequest.id} refundRequest={refundRequest} />
          ))}
        </div>
      )}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium">{children}</dd>
    </div>
  );
}

function RefundRequestCard({ refundRequest: r }: { refundRequest: RefundRequestRow }) {
  const overWatchLimit = r.progress.secondsWatched >= MAX_WATCHED_SECONDS;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <Link
              to={`/courses/${r.courseSlug}`}
              className="text-lg font-semibold hover:underline"
            >
              {r.courseTitle}
            </Link>
            <p className="text-sm text-muted-foreground">
              {r.buyerName} · {r.buyerEmail}
            </p>
          </div>
          <StatusBadge status={r.status} />
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <blockquote className="border-l-2 pl-3 text-sm italic">
          &ldquo;{r.reason}&rdquo;
        </blockquote>

        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Fact label="Paid">
            {formatPrice(r.amountPaid)}
            {r.seatCount > 1 && (
              <span className="font-normal text-muted-foreground">
                {" "}
                · {r.seatCount} seats
              </span>
            )}
          </Fact>
          <Fact label="Refundable amount">{formatPrice(r.refundableAmount)}</Fact>
          <Fact label="Bought">
            {new Date(r.purchasedAt).toLocaleDateString()}
            <span className="font-normal text-muted-foreground">
              {" "}
              · {daysSince(r.purchasedAt)}d ago
            </span>
          </Fact>
          <Fact label="Requested">
            {new Date(r.requestedAt).toLocaleDateString()}
            <span className="font-normal text-muted-foreground">
              {" "}
              · {daysSince(r.purchasedAt) - daysSince(r.requestedAt)}d after buying
            </span>
          </Fact>
          <Fact label="Watched (now)">
            <span className={cn(overWatchLimit && "text-destructive")}>
              {formatWatchTime(r.progress.secondsWatched)}
            </span>
            <span className="font-normal text-muted-foreground">
              {" "}
              of {formatWatchTime(MAX_WATCHED_SECONDS)} limit
            </span>
          </Fact>
          <Fact label="Lessons completed (now)">
            {r.progress.lessonsCompleted} / {r.progress.lessonCount}
          </Fact>
          <Fact label="Earlier refunds on this course">
            <span className={cn(r.previousRefunds > 0 && "text-destructive")}>
              {r.previousRefunds}
            </span>
          </Fact>
          {r.status !== RefundStatus.Open && (
            <Fact label="Resolved">
              {r.resolvedAt ? new Date(r.resolvedAt).toLocaleDateString() : "—"}
              <span className="font-normal text-muted-foreground">
                {" "}
                by {r.reviewerName ?? "unknown"}
              </span>
            </Fact>
          )}
          {r.status === RefundStatus.Approved && (
            <Fact label="Refunded">{formatPrice(r.amountRefunded)}</Fact>
          )}
        </dl>

        {r.status === RefundStatus.Open && <ResolveForm refundRequest={r} />}
      </CardContent>
    </Card>
  );
}

function StatusBadge({ status }: { status: RefundStatus }) {
  const styles: Record<RefundStatus, string> = {
    [RefundStatus.Open]:
      "bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300",
    [RefundStatus.Approved]:
      "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400",
    [RefundStatus.Declined]: "bg-muted text-muted-foreground",
  };
  const labels: Record<RefundStatus, string> = {
    [RefundStatus.Open]: "Open",
    [RefundStatus.Approved]: "Approved",
    [RefundStatus.Declined]: "Declined",
  };

  return (
    <span className={cn("shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium", styles[status])}>
      {labels[status]}
    </span>
  );
}

function ResolveForm({ refundRequest: r }: { refundRequest: RefundRequestRow }) {
  const fetcher = useFetcher<{ ok: boolean; error?: string; message?: string }>();
  const isSubmitting = fetcher.state !== "idle";

  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    if (fetcher.data.ok) toast.success(fetcher.data.message);
    else if (fetcher.data.error) toast.error(fetcher.data.error);
  }, [fetcher.state, fetcher.data]);

  const blocked = r.seatsClaimedBySomeoneElse > 0;

  return (
    <fetcher.Form method="post" className="space-y-3 border-t pt-4">
      <input type="hidden" name="refundId" value={r.id} />

      {blocked && (
        <p className="rounded-md bg-destructive/10 p-2 text-sm text-destructive">
          Someone other than the buyer holds a seat on this purchase, so it
          cannot be approved. Decline it instead.
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor={`amount-${r.id}`}>Refund ($)</Label>
          <Input
            id={`amount-${r.id}`}
            name="amount"
            type="number"
            step="0.01"
            min="0.01"
            max={(r.refundableAmount / 100).toFixed(2)}
            defaultValue={(r.refundableAmount / 100).toFixed(2)}
            className="w-32"
            disabled={blocked}
          />
        </div>
        <Button
          type="submit"
          name="intent"
          value="approve"
          disabled={isSubmitting || blocked}
        >
          Approve
        </Button>
        <Button
          type="submit"
          name="intent"
          value="decline"
          variant="outline"
          formNoValidate
          disabled={isSubmitting}
        >
          Decline
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Approving voids every seat on this purchase and ends the buyer&apos;s
        access now. You can refund less than {formatPrice(r.refundableAmount)},
        but not nothing — decline instead.
      </p>
    </fetcher.Form>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred while loading refund requests.";

  if (isRouteErrorResponse(error)) {
    if (error.status === 401) {
      title = "Sign in required";
      message = typeof error.data === "string" ? error.data : "Please select a user from the DevUI panel.";
    } else if (error.status === 403) {
      title = "Access denied";
      message = typeof error.data === "string" ? error.data : "Only admins can review refund requests.";
    } else {
      title = `Error ${error.status}`;
      message = typeof error.data === "string" ? error.data : error.statusText;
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
