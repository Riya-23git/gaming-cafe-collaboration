-- AlterTable
ALTER TABLE `platform_admins` ADD COLUMN `totp_last_step` INTEGER NULL,
    ADD COLUMN `totp_pending_secret_enc` VARCHAR(255) NULL;

-- AlterTable
ALTER TABLE `staff` ADD COLUMN `totp_last_step` INTEGER NULL,
    ADD COLUMN `totp_pending_secret_enc` VARCHAR(255) NULL;

-- AlterTable
ALTER TABLE `user_sessions` ADD COLUMN `kind` ENUM('CUSTOMER', 'STAFF') NOT NULL DEFAULT 'CUSTOMER',
    ADD COLUMN `mfa_verified_at` DATETIME(3) NULL,
    ADD COLUMN `staff_id` VARCHAR(30) NULL;

-- CreateTable
CREATE TABLE `platform_sessions` (
    `id` VARCHAR(30) NOT NULL,
    `admin_id` VARCHAR(30) NOT NULL,
    `ip` VARCHAR(45) NULL,
    `user_agent` VARCHAR(255) NULL,
    `mfa_verified_at` DATETIME(3) NOT NULL,
    `last_seen_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expires_at` DATETIME(3) NOT NULL,
    `revoked_at` DATETIME(3) NULL,
    `revoke_reason` VARCHAR(120) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `platform_sessions_admin_id_idx`(`admin_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_refresh_tokens` (
    `id` VARCHAR(30) NOT NULL,
    `session_id` VARCHAR(30) NOT NULL,
    `token_hash` CHAR(64) NOT NULL,
    `used_at` DATETIME(3) NULL,
    `revoked_at` DATETIME(3) NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `platform_refresh_tokens_token_hash_key`(`token_hash`),
    INDEX `platform_refresh_tokens_session_id_idx`(`session_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_otp_requests` (
    `id` VARCHAR(30) NOT NULL,
    `email` VARCHAR(190) NOT NULL,
    `code_hash` CHAR(64) NOT NULL,
    `attempts` TINYINT NOT NULL DEFAULT 0,
    `max_attempts` TINYINT NOT NULL DEFAULT 5,
    `send_count` TINYINT NOT NULL DEFAULT 1,
    `last_sent_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expires_at` DATETIME(3) NOT NULL,
    `consumed_at` DATETIME(3) NULL,
    `ip` VARCHAR(45) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `platform_otp_requests_email_created_at_idx`(`email`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `platform_sessions` ADD CONSTRAINT `platform_sessions_admin_id_fkey` FOREIGN KEY (`admin_id`) REFERENCES `platform_admins`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `platform_refresh_tokens` ADD CONSTRAINT `platform_refresh_tokens_session_id_fkey` FOREIGN KEY (`session_id`) REFERENCES `platform_sessions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
