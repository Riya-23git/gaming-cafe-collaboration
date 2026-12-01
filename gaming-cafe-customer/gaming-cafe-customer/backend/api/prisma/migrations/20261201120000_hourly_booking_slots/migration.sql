-- Allow 1-hour booking slots: the booking increment may now be 15, 30 or 60 minutes.
-- The other booking rules in this check are unchanged.
ALTER TABLE `tenants` DROP CONSTRAINT `tenants_booking_rules_chk`;

ALTER TABLE `tenants`
  ADD CONSTRAINT `tenants_booking_rules_chk` CHECK (
    `slot_increment_minutes` IN (15, 30, 60)
    AND `hold_minutes` BETWEEN 1 AND 60
    AND `min_booking_minutes` > 0
    AND `max_booking_minutes` >= `min_booking_minutes`
    AND `advance_payment_percent` BETWEEN 0 AND 100
    AND `cancellation_refund_percent` BETWEEN 0 AND 100
  );
