-- Game pass picture, and "Use game pass" requests (name + mobile) from the customer website. Additive only.
ALTER TABLE `membership_plans` ADD COLUMN `image_url` VARCHAR(500) NULL;

-- CreateTable
CREATE TABLE `game_pass_requests` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `membership_plan_id` VARCHAR(30) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `phone` VARCHAR(20) NOT NULL,
    `status` ENUM('NEW', 'CONTACTED', 'CONVERTED', 'CLOSED') NOT NULL DEFAULT 'NEW',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `game_pass_requests_tenant_id_status_created_at_idx`(`tenant_id`, `status`, `created_at`),
    UNIQUE INDEX `game_pass_requests_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `game_pass_requests` ADD CONSTRAINT `game_pass_requests_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `game_pass_requests` ADD CONSTRAINT `game_pass_requests_tenant_id_membership_plan_id_fkey` FOREIGN KEY (`tenant_id`, `membership_plan_id`) REFERENCES `membership_plans`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;
