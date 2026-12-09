-- Real-time session management: 15-minute reminders, time-up, customer extensions waiting for staff to start them,
-- and pop-up alerts for customers and staff. Additive only.
-- AlterTable
ALTER TABLE `bookings` ADD COLUMN `original_duration_minutes` SMALLINT NULL,
    ADD COLUMN `session_reminder_at` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `session_events` MODIFY `type` ENUM('START', 'PAUSE', 'RESUME', 'EXTEND', 'WARNING_SENT', 'OVERTIME', 'END', 'TIME_UP', 'EXTENSION_REQUESTED', 'EXTENSION_CANCELLED') NOT NULL;

-- AlterTable
ALTER TABLE `sessions` ADD COLUMN `final_amount` DECIMAL(12, 2) NULL,
    ADD COLUMN `played_seconds` INTEGER NULL,
    ADD COLUMN `time_up_at` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `session_extensions` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `session_id` VARCHAR(30) NOT NULL,
    `booking_id` VARCHAR(30) NOT NULL,
    `minutes` SMALLINT NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `status` ENUM('REQUESTED', 'APPROVED', 'CANCELLED') NOT NULL DEFAULT 'REQUESTED',
    `previous_end_at` DATETIME(3) NOT NULL,
    `pending_key` VARCHAR(30) NULL,
    `requested_by` ENUM('CUSTOMER', 'STAFF', 'PLATFORM_ADMIN', 'SYSTEM', 'WEBHOOK') NOT NULL,
    `requested_by_id` VARCHAR(30) NULL,
    `requested_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `started_at` DATETIME(3) NULL,
    `started_by_id` VARCHAR(30) NULL,
    `cancelled_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `session_extensions_tenant_id_session_id_created_at_idx`(`tenant_id`, `session_id`, `created_at`),
    UNIQUE INDEX `session_extensions_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `session_extensions_tenant_id_pending_key_key`(`tenant_id`, `pending_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `session_alerts` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `branch_id` VARCHAR(30) NOT NULL,
    `booking_id` VARCHAR(30) NOT NULL,
    `session_id` VARCHAR(30) NULL,
    `user_id` VARCHAR(30) NULL,
    `audience` ENUM('CUSTOMER', 'STAFF') NOT NULL,
    `kind` ENUM('REMINDER', 'STARTED', 'TIME_UP', 'EXTENSION_REQUESTED', 'EXTENSION_STARTED', 'COMPLETED') NOT NULL,
    `title` VARCHAR(200) NOT NULL,
    `body` TEXT NOT NULL,
    `data` JSON NULL,
    `dedupe_key` VARCHAR(120) NOT NULL,
    `seen_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `session_alerts_tenant_id_audience_user_id_created_at_idx`(`tenant_id`, `audience`, `user_id`, `created_at`),
    INDEX `session_alerts_tenant_id_audience_branch_id_created_at_idx`(`tenant_id`, `audience`, `branch_id`, `created_at`),
    UNIQUE INDEX `session_alerts_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `session_alerts_tenant_id_dedupe_key_key`(`tenant_id`, `dedupe_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `session_extensions` ADD CONSTRAINT `session_extensions_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `session_extensions` ADD CONSTRAINT `session_extensions_tenant_id_session_id_fkey` FOREIGN KEY (`tenant_id`, `session_id`) REFERENCES `sessions`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `session_extensions` ADD CONSTRAINT `session_extensions_tenant_id_booking_id_fkey` FOREIGN KEY (`tenant_id`, `booking_id`) REFERENCES `bookings`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `session_alerts` ADD CONSTRAINT `session_alerts_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `session_alerts` ADD CONSTRAINT `session_alerts_tenant_id_booking_id_fkey` FOREIGN KEY (`tenant_id`, `booking_id`) REFERENCES `bookings`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `session_alerts` ADD CONSTRAINT `session_alerts_tenant_id_session_id_fkey` FOREIGN KEY (`tenant_id`, `session_id`) REFERENCES `sessions`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

