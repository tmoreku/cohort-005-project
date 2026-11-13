-- Every coupon becomes a Seat on a team Purchase, keeping its Seat Link.
INSERT INTO `seats` (`purchase_id`, `course_id`, `team_id`, `code`, `claimed_by_user_id`, `claimed_at`, `created_at`)
SELECT `purchase_id`, `course_id`, `team_id`, `code`, `redeemed_by_user_id`, `redeemed_at`, `created_at` FROM `coupons`;--> statement-breakpoint
-- A Purchase with no coupons bought one Seat, claimed by its Buyer when they paid.
INSERT INTO `seats` (`purchase_id`, `course_id`, `claimed_by_user_id`, `claimed_at`, `created_at`)
SELECT `p`.`id`, `p`.`course_id`, `p`.`user_id`, `p`.`created_at`, `p`.`created_at` FROM `purchases` `p`
WHERE NOT EXISTS (SELECT 1 FROM `coupons` `c` WHERE `c`.`purchase_id` = `p`.`id`);--> statement-breakpoint
-- Each Enrollment is held through the Seat its Student claimed on that course.
-- Enrollments with no such Seat (no Purchase behind them) stay unlinked.
UPDATE `enrollments` SET `seat_id` = (
  SELECT `s`.`id` FROM `seats` `s`
  WHERE `s`.`claimed_by_user_id` = `enrollments`.`user_id` AND `s`.`course_id` = `enrollments`.`course_id`
  ORDER BY `s`.`claimed_at` DESC LIMIT 1
);--> statement-breakpoint
-- Requests raised before the Refundable Amount was stored: never more than the
-- Buyer paid, nor more than the list price of the Seats they bought.
UPDATE `refunds` SET `refundable_amount` = (
  SELECT MIN(`p`.`amount_paid`, `c`.`price` * (SELECT COUNT(*) FROM `seats` `s` WHERE `s`.`purchase_id` = `p`.`id`))
  FROM `purchases` `p` JOIN `courses` `c` ON `c`.`id` = `p`.`course_id`
  WHERE `p`.`id` = `refunds`.`purchase_id`
);--> statement-breakpoint
DROP TABLE `coupons`;
