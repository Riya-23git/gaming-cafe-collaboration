-- AlterTable
ALTER TABLE `orders` ADD COLUMN `cancel_reason` VARCHAR(255) NULL,
    ADD COLUMN `cancelled_at` DATETIME(3) NULL,
    ADD COLUMN `confirmed_at` DATETIME(3) NULL,
    ADD COLUMN `preparing_at` DATETIME(3) NULL,
    ADD COLUMN `ready_at` DATETIME(3) NULL,
    ADD COLUMN `served_at` DATETIME(3) NULL,
    ADD COLUMN `version` INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `sessions` ADD COLUMN `running_station_id` VARCHAR(30) NULL;

-- AlterTable
ALTER TABLE `staff_shifts` ADD COLUMN `closed_by_id` VARCHAR(30) NULL,
    ADD COLUMN `open_staff_id` VARCHAR(30) NULL;

-- AlterTable
ALTER TABLE `tax_invoices` ADD COLUMN `access_token` VARCHAR(64) NULL,
    ADD COLUMN `buyer_phone` VARCHAR(20) NULL,
    ADD COLUMN `cancel_reason` VARCHAR(255) NULL,
    ADD COLUMN `cancelled_at` DATETIME(3) NULL,
    ADD COLUMN `issued_by_id` VARCHAR(30) NULL;

-- AlterTable
ALTER TABLE `tenants` ADD COLUMN `allow_session_pause` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `auto_no_show` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `food_sac_code` VARCHAR(10) NOT NULL DEFAULT '996331',
    ADD COLUMN `gaming_gst_rate_percent` DECIMAL(5, 2) NOT NULL DEFAULT 18.00,
    ADD COLUMN `gaming_sac_code` VARCHAR(10) NOT NULL DEFAULT '999649',
    ADD COLUMN `max_pause_minutes` SMALLINT NOT NULL DEFAULT 30,
    ADD COLUMN `overtime_grace_minutes` SMALLINT NOT NULL DEFAULT 5,
    ADD COLUMN `staff_discount_limit_percent` TINYINT NOT NULL DEFAULT 10;

-- Backfill: existing invoices get a random access token, then the column becomes required.
UPDATE `tax_invoices` SET `access_token` = REPLACE(UUID(), '-', '') WHERE `access_token` IS NULL;
ALTER TABLE `tax_invoices` MODIFY `access_token` VARCHAR(64) NOT NULL;

-- Backfill the DB-enforced locks for rows that are already running / open.
UPDATE `sessions` SET `running_station_id` = `station_id` WHERE `status` IN ('ACTIVE', 'PAUSED');
UPDATE `staff_shifts` SET `open_staff_id` = `staff_id` WHERE `status` = 'OPEN';

-- CreateIndex
CREATE INDEX `sessions_tenant_id_status_scheduled_end_at_idx` ON `sessions`(`tenant_id`, `status`, `scheduled_end_at`);

-- CreateIndex
CREATE UNIQUE INDEX `sessions_tenant_id_running_station_id_key` ON `sessions`(`tenant_id`, `running_station_id`);

-- CreateIndex
CREATE INDEX `staff_shifts_tenant_id_staff_id_opened_at_idx` ON `staff_shifts`(`tenant_id`, `staff_id`, `opened_at`);

-- CreateIndex
CREATE UNIQUE INDEX `staff_shifts_tenant_id_open_staff_id_key` ON `staff_shifts`(`tenant_id`, `open_staff_id`);

-- CreateIndex
CREATE UNIQUE INDEX `tax_invoices_access_token_key` ON `tax_invoices`(`access_token`);

-- RedefineIndex
CREATE INDEX `orders_tenant_id_booking_id_idx` ON `orders`(`tenant_id`, `booking_id`);
DROP INDEX IF EXISTS `orders_tenant_id_booking_id_fkey` ON `orders`;

-- RedefineIndex
CREATE INDEX `tax_invoices_tenant_id_booking_id_idx` ON `tax_invoices`(`tenant_id`, `booking_id`);
DROP INDEX IF EXISTS `tax_invoices_tenant_id_booking_id_fkey` ON `tax_invoices`;

-- RedefineIndex
CREATE INDEX `tax_invoices_tenant_id_order_id_idx` ON `tax_invoices`(`tenant_id`, `order_id`);
DROP INDEX IF EXISTS `tax_invoices_tenant_id_order_id_fkey` ON `tax_invoices`;

