-- AlterTable
ALTER TABLE `bookings` ADD COLUMN `membership_minutes_used` SMALLINT NOT NULL DEFAULT 0,
    ADD COLUMN `user_membership_id` VARCHAR(30) NULL;

-- AlterTable
ALTER TABLE `coupons` ADD COLUMN `user_id` VARCHAR(30) NULL;

-- AlterTable
ALTER TABLE `notifications` ADD COLUMN `campaign_id` VARCHAR(30) NULL;

-- AlterTable
ALTER TABLE `tenants` ADD COLUMN `birthday_offer_percent` TINYINT NOT NULL DEFAULT 0,
    ADD COLUMN `birthday_offer_valid_days` SMALLINT NOT NULL DEFAULT 7,
    ADD COLUMN `referral_referee_points` INTEGER NOT NULL DEFAULT 50,
    ADD COLUMN `referral_referrer_points` INTEGER NOT NULL DEFAULT 100;

-- AlterTable
ALTER TABLE `user_sessions` ADD COLUMN `impersonated_by_admin_id` VARCHAR(30) NULL,
    ADD COLUMN `impersonation_reason` VARCHAR(255) NULL;

-- AlterTable
ALTER TABLE `users` ADD COLUMN `birthday_offer_year` SMALLINT NULL,
    ADD COLUMN `referral_rewarded_at` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `campaigns` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `template_key` VARCHAR(80) NOT NULL,
    `params` JSON NOT NULL,
    `segment` ENUM('ALL_CONSENTED', 'INACTIVE', 'ACTIVE_RECENTLY', 'MEMBERS', 'BIRTHDAY_MONTH') NOT NULL,
    `segment_days` SMALLINT NULL,
    `status` ENUM('DRAFT', 'SCHEDULED', 'SENDING', 'SENT', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `scheduled_at` DATETIME(3) NULL,
    `started_at` DATETIME(3) NULL,
    `completed_at` DATETIME(3) NULL,
    `recipient_count` INTEGER NOT NULL DEFAULT 0,
    `created_by_id` VARCHAR(30) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `campaigns_tenant_id_status_scheduled_at_idx`(`tenant_id`, `status`, `scheduled_at`),
    UNIQUE INDEX `campaigns_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `subscription_payments` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `subscription_id` VARCHAR(30) NOT NULL,
    `razorpay_payment_id` VARCHAR(60) NULL,
    `razorpay_invoice_id` VARCHAR(60) NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `status` ENUM('PAID', 'FAILED', 'REFUNDED') NOT NULL,
    `period_start` DATETIME(3) NULL,
    `period_end` DATETIME(3) NULL,
    `failure_reason` VARCHAR(500) NULL,
    `paid_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `subscription_payments_razorpay_payment_id_key`(`razorpay_payment_id`),
    INDEX `subscription_payments_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    INDEX `subscription_payments_status_created_at_idx`(`status`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `notifications_tenant_id_campaign_id_idx` ON `notifications`(`tenant_id`, `campaign_id`);

-- AddForeignKey
ALTER TABLE `bookings` ADD CONSTRAINT `bookings_tenant_id_user_membership_id_fkey` FOREIGN KEY (`tenant_id`, `user_membership_id`) REFERENCES `user_memberships`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_tenant_id_campaign_id_fkey` FOREIGN KEY (`tenant_id`, `campaign_id`) REFERENCES `campaigns`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `campaigns` ADD CONSTRAINT `campaigns_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `subscription_payments` ADD CONSTRAINT `subscription_payments_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `subscription_payments` ADD CONSTRAINT `subscription_payments_subscription_id_fkey` FOREIGN KEY (`subscription_id`) REFERENCES `tenant_subscriptions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
