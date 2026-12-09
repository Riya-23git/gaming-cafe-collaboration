-- Admin panel completion: more staff roles, bank transfer payments, staff HR fields, attendance lateness,
-- and indexes for the dashboard and reports. Additive only: existing rows keep their values.

-- Staff roles: Receptionist and Gaming staff join Owner (tenant admin), Manager and Staff (counter staff).
ALTER TABLE `staff` MODIFY `role` ENUM('OWNER', 'MANAGER', 'STAFF', 'RECEPTIONIST', 'GAMING_STAFF') NOT NULL;

-- Bank transfer as a recorded counter payment method (payments and expenses share the enum).
ALTER TABLE `payments` MODIFY `method` ENUM('CASH', 'UPI', 'CARD', 'WALLET', 'ONLINE', 'BANK_TRANSFER') NOT NULL;
ALTER TABLE `expenses` MODIFY `payment_method` ENUM('CASH', 'UPI', 'CARD', 'WALLET', 'ONLINE', 'BANK_TRANSFER') NOT NULL;

-- Staff HR details (all optional) and the usual shift start used for late-arrival tracking.
ALTER TABLE `staff`
  ADD COLUMN `salary` DECIMAL(12, 2) NULL AFTER `employee_code`,
  ADD COLUMN `joining_date` DATE NULL AFTER `salary`,
  ADD COLUMN `shift_start_minute` SMALLINT NULL AFTER `joining_date`;

-- Attendance: minutes late at check-in (fixed when recorded) and who recorded a manual entry.
ALTER TABLE `staff_attendance`
  ADD COLUMN `late_minutes` SMALLINT NOT NULL DEFAULT 0 AFTER `clock_out_at`,
  ADD COLUMN `marked_by_id` VARCHAR(30) NULL AFTER `notes`;

-- Grace period before a check-in counts as late (per cafe).
ALTER TABLE `tenants` ADD COLUMN `attendance_grace_minutes` SMALLINT NOT NULL DEFAULT 10 AFTER `staff_discount_limit_percent`;

-- Dashboard / report lookups.
CREATE INDEX `bookings_tenant_id_source_start_at_idx` ON `bookings`(`tenant_id`, `source`, `start_at`);
CREATE INDEX `bookings_tenant_id_status_start_at_idx` ON `bookings`(`tenant_id`, `status`, `start_at`);
CREATE INDEX `payments_tenant_id_received_by_id_captured_at_idx` ON `payments`(`tenant_id`, `received_by_id`, `captured_at`);
CREATE INDEX `audit_logs_tenant_id_actor_id_created_at_idx` ON `audit_logs`(`tenant_id`, `actor_id`, `created_at`);
CREATE INDEX `staff_attendance_tenant_id_date_idx` ON `staff_attendance`(`tenant_id`, `date`);
