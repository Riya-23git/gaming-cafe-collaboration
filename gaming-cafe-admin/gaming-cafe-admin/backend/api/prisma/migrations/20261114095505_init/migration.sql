-- CreateTable
CREATE TABLE `tenants` (
    `id` VARCHAR(30) NOT NULL,
    `slug` VARCHAR(63) NOT NULL,
    `name` VARCHAR(150) NOT NULL,
    `legal_name` VARCHAR(200) NULL,
    `gstin` VARCHAR(15) NULL,
    `status` ENUM('PENDING', 'TRIAL', 'ACTIVE', 'SUSPENDED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
    `plan_id` VARCHAR(30) NULL,
    `timezone` VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
    `currency` CHAR(3) NOT NULL DEFAULT 'INR',
    `default_locale` VARCHAR(10) NOT NULL DEFAULT 'en',
    `supported_locales` JSON NOT NULL,
    `owner_email` VARCHAR(190) NULL,
    `owner_phone` VARCHAR(20) NULL,
    `slot_increment_minutes` SMALLINT NOT NULL DEFAULT 30,
    `hold_minutes` SMALLINT NOT NULL DEFAULT 10,
    `min_booking_minutes` SMALLINT NOT NULL DEFAULT 60,
    `max_booking_minutes` SMALLINT NOT NULL DEFAULT 480,
    `max_advance_days` SMALLINT NOT NULL DEFAULT 30,
    `advance_payment_percent` TINYINT NOT NULL DEFAULT 100,
    `cancellation_cutoff_minutes` SMALLINT NOT NULL DEFAULT 120,
    `cancellation_refund_percent` TINYINT NOT NULL DEFAULT 100,
    `grace_minutes` SMALLINT NOT NULL DEFAULT 15,
    `allow_extensions` BOOLEAN NOT NULL DEFAULT true,
    `max_extension_minutes` SMALLINT NOT NULL DEFAULT 120,
    `loyalty_points_per100` SMALLINT NOT NULL DEFAULT 5,
    `loyalty_point_value` DECIMAL(8, 2) NOT NULL DEFAULT 1.00,
    `settlement_model` ENUM('TENANT_DIRECT') NOT NULL DEFAULT 'TENANT_DIRECT',
    `trial_ends_at` DATETIME(3) NULL,
    `approved_at` DATETIME(3) NULL,
    `suspended_at` DATETIME(3) NULL,
    `suspension_reason` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tenants_slug_key`(`slug`),
    INDEX `tenants_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `plans` (
    `id` VARCHAR(30) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `description` VARCHAR(500) NULL,
    `monthly_price` DECIMAL(12, 2) NOT NULL,
    `annual_price` DECIMAL(12, 2) NOT NULL,
    `trial_days` SMALLINT NOT NULL DEFAULT 14,
    `max_branches` INTEGER NOT NULL,
    `max_stations` INTEGER NOT NULL,
    `max_staff` INTEGER NOT NULL,
    `max_customers` INTEGER NOT NULL,
    `storage_limit_mb` INTEGER NOT NULL,
    `features` JSON NOT NULL,
    `razorpay_plan_id_monthly` VARCHAR(60) NULL,
    `razorpay_plan_id_annual` VARCHAR(60) NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `plans_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tenant_subscriptions` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `plan_id` VARCHAR(30) NOT NULL,
    `status` ENUM('TRIALING', 'ACTIVE', 'PAST_DUE', 'GRACE', 'CANCELLED', 'EXPIRED') NOT NULL,
    `billing_cycle` ENUM('MONTHLY', 'ANNUAL') NOT NULL DEFAULT 'MONTHLY',
    `razorpay_subscription_id` VARCHAR(60) NULL,
    `current_period_start` DATETIME(3) NULL,
    `current_period_end` DATETIME(3) NULL,
    `trial_ends_at` DATETIME(3) NULL,
    `grace_ends_at` DATETIME(3) NULL,
    `cancel_at_period_end` BOOLEAN NOT NULL DEFAULT false,
    `cancelled_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tenant_subscriptions_razorpay_subscription_id_key`(`razorpay_subscription_id`),
    INDEX `tenant_subscriptions_tenant_id_status_idx`(`tenant_id`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_roles` (
    `id` VARCHAR(30) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name` VARCHAR(100) NOT NULL,
    `permissions` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `platform_roles_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_admins` (
    `id` VARCHAR(30) NOT NULL,
    `email` VARCHAR(190) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `role_id` VARCHAR(30) NOT NULL,
    `totp_secret_enc` VARCHAR(255) NULL,
    `totp_enabled_at` DATETIME(3) NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `last_login_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `platform_admins_email_key`(`email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_audit_logs` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `admin_id` VARCHAR(30) NULL,
    `action` VARCHAR(100) NOT NULL,
    `target_tenant_id` VARCHAR(30) NULL,
    `target_type` VARCHAR(60) NULL,
    `target_id` VARCHAR(60) NULL,
    `impersonation` BOOLEAN NOT NULL DEFAULT false,
    `ip` VARCHAR(45) NULL,
    `user_agent` VARCHAR(255) NULL,
    `request_id` VARCHAR(64) NULL,
    `metadata` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `platform_audit_logs_target_tenant_id_created_at_idx`(`target_tenant_id`, `created_at`),
    INDEX `platform_audit_logs_admin_id_created_at_idx`(`admin_id`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tenant_domains` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `hostname` VARCHAR(253) NOT NULL,
    `type` ENUM('SUBDOMAIN', 'CUSTOM') NOT NULL,
    `is_primary` BOOLEAN NOT NULL DEFAULT false,
    `status` ENUM('PENDING_VERIFICATION', 'VERIFIED', 'FAILED', 'DISABLED') NOT NULL DEFAULT 'PENDING_VERIFICATION',
    `verification_token` VARCHAR(64) NOT NULL,
    `verified_at` DATETIME(3) NULL,
    `ssl_status` ENUM('NONE', 'PENDING', 'ACTIVE', 'EXPIRING', 'FAILED') NOT NULL DEFAULT 'NONE',
    `ssl_expires_at` DATETIME(3) NULL,
    `last_checked_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tenant_domains_hostname_key`(`hostname`),
    INDEX `tenant_domains_tenant_id_idx`(`tenant_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `platform_settings` (
    `key` VARCHAR(100) NOT NULL,
    `value` JSON NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,

    PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tenant_integrations` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `provider` ENUM('RAZORPAY', 'WHATSAPP_CLOUD', 'SMTP', 'RESEND', 'GOOGLE_MAPS', 'GA4', 'CLARITY') NOT NULL,
    `status` ENUM('NOT_CONFIGURED', 'ACTIVE', 'INVALID', 'DISABLED') NOT NULL DEFAULT 'NOT_CONFIGURED',
    `public_config` JSON NOT NULL,
    `secrets_enc` TEXT NULL,
    `last_verified_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tenant_integrations_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `tenant_integrations_tenant_id_provider_key`(`tenant_id`, `provider`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `number_sequences` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `key` VARCHAR(60) NOT NULL,
    `prefix` VARCHAR(20) NOT NULL,
    `current` INTEGER NOT NULL DEFAULT 0,
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `number_sequences_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `number_sequences_tenant_id_key_key`(`tenant_id`, `key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `branches` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `slug` VARCHAR(80) NOT NULL,
    `address_line1` VARCHAR(200) NOT NULL,
    `address_line2` VARCHAR(200) NULL,
    `city` VARCHAR(80) NOT NULL,
    `state` VARCHAR(80) NOT NULL,
    `postal_code` VARCHAR(12) NOT NULL,
    `country` CHAR(2) NOT NULL DEFAULT 'IN',
    `latitude` DECIMAL(9, 6) NULL,
    `longitude` DECIMAL(9, 6) NULL,
    `phone` VARCHAR(20) NULL,
    `whatsapp` VARCHAR(20) NULL,
    `email` VARCHAR(190) NULL,
    `google_maps_url` VARCHAR(500) NULL,
    `gstin` VARCHAR(15) NULL,
    `opening_hours` JSON NOT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `branches_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `branches_tenant_id_slug_key`(`tenant_id`, `slug`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `stations` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `branch_id` VARCHAR(30) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `code` VARCHAR(20) NOT NULL,
    `console_type` ENUM('PS4', 'PS5', 'PS5_PRO', 'PC', 'VR', 'RACING_SIM') NOT NULL,
    `console_generation` VARCHAR(40) NULL,
    `screen_size_inches` DECIMAL(4, 1) NULL,
    `screen_type` VARCHAR(60) NULL,
    `max_players` TINYINT NOT NULL DEFAULT 1,
    `controller_count` TINYINT NOT NULL DEFAULT 1,
    `features` JSON NOT NULL,
    `specifications` JSON NOT NULL,
    `images` JSON NOT NULL,
    `base_price_per_hour` DECIMAL(12, 2) NOT NULL,
    `status` ENUM('ACTIVE', 'MAINTENANCE', 'OFFLINE') NOT NULL DEFAULT 'ACTIVE',
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `floor_x` INTEGER NULL,
    `floor_y` INTEGER NULL,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `stations_tenant_id_branch_id_console_type_idx`(`tenant_id`, `branch_id`, `console_type`),
    UNIQUE INDEX `stations_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `stations_tenant_id_branch_id_code_key`(`tenant_id`, `branch_id`, `code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `station_maintenance` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `station_id` VARCHAR(30) NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `starts_at` DATETIME(3) NOT NULL,
    `ends_at` DATETIME(3) NULL,
    `resolved_at` DATETIME(3) NULL,
    `notes` TEXT NULL,
    `created_by_id` VARCHAR(30) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `station_maintenance_tenant_id_station_id_starts_at_idx`(`tenant_id`, `station_id`, `starts_at`),
    UNIQUE INDEX `station_maintenance_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `pricing_rules` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `branch_id` VARCHAR(30) NULL,
    `station_id` VARCHAR(30) NULL,
    `console_type` ENUM('PS4', 'PS5', 'PS5_PRO', 'PC', 'VR', 'RACING_SIM') NULL,
    `name` VARCHAR(120) NOT NULL,
    `day_type` ENUM('ANY', 'WEEKDAY', 'WEEKEND', 'HOLIDAY') NOT NULL DEFAULT 'ANY',
    `start_minute` SMALLINT NOT NULL DEFAULT 0,
    `end_minute` SMALLINT NOT NULL DEFAULT 1440,
    `min_players` TINYINT NULL,
    `max_players` TINYINT NULL,
    `price_per_hour` DECIMAL(12, 2) NOT NULL,
    `extra_player_per_hour` DECIMAL(12, 2) NULL,
    `priority` INTEGER NOT NULL DEFAULT 0,
    `valid_from` DATETIME(3) NULL,
    `valid_to` DATETIME(3) NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `pricing_rules_tenant_id_is_active_console_type_idx`(`tenant_id`, `is_active`, `console_type`),
    UNIQUE INDEX `pricing_rules_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `holidays` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `branch_id` VARCHAR(30) NULL,
    `date` DATE NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `holidays_tenant_id_date_idx`(`tenant_id`, `date`),
    UNIQUE INDEX `holidays_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `holidays_tenant_id_branch_id_date_key`(`tenant_id`, `branch_id`, `date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `users` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `phone` VARCHAR(20) NOT NULL,
    `phone_verified_at` DATETIME(3) NULL,
    `name` VARCHAR(120) NULL,
    `email` VARCHAR(190) NULL,
    `email_verified_at` DATETIME(3) NULL,
    `date_of_birth` DATE NULL,
    `avatar_url` VARCHAR(500) NULL,
    `locale` VARCHAR(10) NOT NULL DEFAULT 'en',
    `status` ENUM('ACTIVE', 'BLOCKED', 'LOCKED') NOT NULL DEFAULT 'ACTIVE',
    `locked_until` DATETIME(3) NULL,
    `blocked_reason` VARCHAR(500) NULL,
    `whatsapp_opt_in` BOOLEAN NOT NULL DEFAULT false,
    `whatsapp_opt_in_at` DATETIME(3) NULL,
    `marketing_consent` BOOLEAN NOT NULL DEFAULT false,
    `marketing_consent_at` DATETIME(3) NULL,
    `referral_code` VARCHAR(16) NOT NULL,
    `referred_by_id` VARCHAR(30) NULL,
    `wallet_balance` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `loyalty_points` INTEGER NOT NULL DEFAULT 0,
    `crm_notes` TEXT NULL,
    `last_login_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `users_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    UNIQUE INDEX `users_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `users_tenant_id_phone_key`(`tenant_id`, `phone`),
    UNIQUE INDEX `users_tenant_id_referral_code_key`(`tenant_id`, `referral_code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `user_sessions` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `user_id` VARCHAR(30) NOT NULL,
    `ip` VARCHAR(45) NULL,
    `user_agent` VARCHAR(255) NULL,
    `last_seen_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expires_at` DATETIME(3) NOT NULL,
    `revoked_at` DATETIME(3) NULL,
    `revoke_reason` VARCHAR(120) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `user_sessions_tenant_id_user_id_idx`(`tenant_id`, `user_id`),
    UNIQUE INDEX `user_sessions_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `refresh_tokens` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `session_id` VARCHAR(30) NOT NULL,
    `token_hash` CHAR(64) NOT NULL,
    `parent_id` VARCHAR(30) NULL,
    `used_at` DATETIME(3) NULL,
    `revoked_at` DATETIME(3) NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `refresh_tokens_token_hash_key`(`token_hash`),
    INDEX `refresh_tokens_tenant_id_session_id_idx`(`tenant_id`, `session_id`),
    UNIQUE INDEX `refresh_tokens_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `otp_requests` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `phone` VARCHAR(20) NOT NULL,
    `purpose` ENUM('LOGIN', 'RECOVERY', 'STAFF_LOGIN') NOT NULL,
    `channel` ENUM('WHATSAPP', 'SMS', 'EMAIL') NOT NULL DEFAULT 'WHATSAPP',
    `code_hash` CHAR(64) NOT NULL,
    `attempts` TINYINT NOT NULL DEFAULT 0,
    `max_attempts` TINYINT NOT NULL DEFAULT 5,
    `send_count` TINYINT NOT NULL DEFAULT 1,
    `last_sent_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expires_at` DATETIME(3) NOT NULL,
    `consumed_at` DATETIME(3) NULL,
    `ip` VARCHAR(45) NULL,
    `delivery_status` VARCHAR(30) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `otp_requests_tenant_id_phone_created_at_idx`(`tenant_id`, `phone`, `created_at`),
    UNIQUE INDEX `otp_requests_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `games` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `title` VARCHAR(150) NOT NULL,
    `slug` VARCHAR(160) NOT NULL,
    `genre` ENUM('ACTION', 'ADVENTURE', 'RACING', 'SPORTS', 'FIGHTING', 'MULTIPLAYER', 'SIMULATION', 'SHOOTING', 'OTHER') NOT NULL,
    `supported_consoles` JSON NOT NULL,
    `cover_image_url` VARCHAR(500) NULL,
    `description` TEXT NULL,
    `min_players` TINYINT NOT NULL DEFAULT 1,
    `max_players` TINYINT NOT NULL DEFAULT 1,
    `age_rating` VARCHAR(10) NULL,
    `is_multiplayer` BOOLEAN NOT NULL DEFAULT false,
    `is_featured` BOOLEAN NOT NULL DEFAULT false,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `games_tenant_id_genre_idx`(`tenant_id`, `genre`),
    INDEX `games_tenant_id_is_featured_idx`(`tenant_id`, `is_featured`),
    UNIQUE INDEX `games_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `games_tenant_id_slug_key`(`tenant_id`, `slug`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `station_games` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `station_id` VARCHAR(30) NOT NULL,
    `game_id` VARCHAR(30) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `station_games_tenant_id_game_id_idx`(`tenant_id`, `game_id`),
    UNIQUE INDEX `station_games_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `station_games_tenant_id_station_id_game_id_key`(`tenant_id`, `station_id`, `game_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `bookings` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `booking_number` VARCHAR(30) NOT NULL,
    `user_id` VARCHAR(30) NULL,
    `branch_id` VARCHAR(30) NOT NULL,
    `station_id` VARCHAR(30) NOT NULL,
    `coupon_id` VARCHAR(30) NULL,
    `status` ENUM('HELD', 'PENDING_PAYMENT', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW') NOT NULL DEFAULT 'HELD',
    `source` ENUM('ONLINE', 'POS', 'ADMIN') NOT NULL DEFAULT 'ONLINE',
    `start_at` DATETIME(3) NOT NULL,
    `end_at` DATETIME(3) NOT NULL,
    `duration_minutes` SMALLINT NOT NULL,
    `players` TINYINT NOT NULL DEFAULT 1,
    `subtotal` DECIMAL(12, 2) NOT NULL,
    `discount_total` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `coupon_discount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `loyalty_points_redeemed` INTEGER NOT NULL DEFAULT 0,
    `loyalty_discount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `membership_discount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `tax_total` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `total` DECIMAL(12, 2) NOT NULL,
    `advance_required` DECIMAL(12, 2) NOT NULL,
    `amount_paid` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `amount_refunded` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `currency` CHAR(3) NOT NULL DEFAULT 'INR',
    `pricing_snapshot` JSON NOT NULL,
    `hold_expires_at` DATETIME(3) NULL,
    `confirmed_at` DATETIME(3) NULL,
    `checked_in_at` DATETIME(3) NULL,
    `completed_at` DATETIME(3) NULL,
    `cancelled_at` DATETIME(3) NULL,
    `cancel_reason` VARCHAR(500) NULL,
    `no_show_at` DATETIME(3) NULL,
    `qr_token` VARCHAR(64) NOT NULL,
    `customer_name` VARCHAR(120) NULL,
    `customer_phone` VARCHAR(20) NULL,
    `notes` TEXT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `bookings_qr_token_key`(`qr_token`),
    INDEX `bookings_tenant_id_station_id_start_at_idx`(`tenant_id`, `station_id`, `start_at`),
    INDEX `bookings_tenant_id_branch_id_start_at_idx`(`tenant_id`, `branch_id`, `start_at`),
    INDEX `bookings_tenant_id_user_id_start_at_idx`(`tenant_id`, `user_id`, `start_at`),
    INDEX `bookings_tenant_id_status_hold_expires_at_idx`(`tenant_id`, `status`, `hold_expires_at`),
    UNIQUE INDEX `bookings_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `bookings_tenant_id_booking_number_key`(`tenant_id`, `booking_number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `booking_slots` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `station_id` VARCHAR(30) NOT NULL,
    `booking_id` VARCHAR(30) NOT NULL,
    `slot_start` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `booking_slots_tenant_id_booking_id_idx`(`tenant_id`, `booking_id`),
    UNIQUE INDEX `booking_slots_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `booking_slots_tenant_id_station_id_slot_start_key`(`tenant_id`, `station_id`, `slot_start`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `booking_status_history` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `booking_id` VARCHAR(30) NOT NULL,
    `from_status` ENUM('HELD', 'PENDING_PAYMENT', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW') NULL,
    `to_status` ENUM('HELD', 'PENDING_PAYMENT', 'CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW') NOT NULL,
    `actor_type` ENUM('CUSTOMER', 'STAFF', 'PLATFORM_ADMIN', 'SYSTEM', 'WEBHOOK') NOT NULL,
    `actor_id` VARCHAR(30) NULL,
    `reason` VARCHAR(500) NULL,
    `metadata` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `booking_status_history_tenant_id_booking_id_created_at_idx`(`tenant_id`, `booking_id`, `created_at`),
    UNIQUE INDEX `booking_status_history_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sessions` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `booking_id` VARCHAR(30) NOT NULL,
    `branch_id` VARCHAR(30) NOT NULL,
    `station_id` VARCHAR(30) NOT NULL,
    `user_id` VARCHAR(30) NULL,
    `status` ENUM('ACTIVE', 'PAUSED', 'ENDED') NOT NULL DEFAULT 'ACTIVE',
    `started_at` DATETIME(3) NOT NULL,
    `scheduled_end_at` DATETIME(3) NOT NULL,
    `ended_at` DATETIME(3) NULL,
    `paused_at` DATETIME(3) NULL,
    `total_paused_seconds` INTEGER NOT NULL DEFAULT 0,
    `overtime_minutes` INTEGER NOT NULL DEFAULT 0,
    `overtime_amount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `warning_sent_at` DATETIME(3) NULL,
    `started_by_id` VARCHAR(30) NULL,
    `ended_by_id` VARCHAR(30) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `sessions_tenant_id_station_id_status_idx`(`tenant_id`, `station_id`, `status`),
    UNIQUE INDEX `sessions_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `sessions_tenant_id_booking_id_key`(`tenant_id`, `booking_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `session_events` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `session_id` VARCHAR(30) NOT NULL,
    `type` ENUM('START', 'PAUSE', 'RESUME', 'EXTEND', 'WARNING_SENT', 'OVERTIME', 'END') NOT NULL,
    `minutes_delta` INTEGER NOT NULL DEFAULT 0,
    `amount_delta` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `actor_type` ENUM('CUSTOMER', 'STAFF', 'PLATFORM_ADMIN', 'SYSTEM', 'WEBHOOK') NOT NULL,
    `actor_id` VARCHAR(30) NULL,
    `metadata` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `session_events_tenant_id_session_id_created_at_idx`(`tenant_id`, `session_id`, `created_at`),
    UNIQUE INDEX `session_events_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `menu_categories` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `slug` VARCHAR(80) NOT NULL,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `menu_categories_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `menu_categories_tenant_id_slug_key`(`tenant_id`, `slug`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `menu_items` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `category_id` VARCHAR(30) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `description` VARCHAR(500) NULL,
    `image_url` VARCHAR(500) NULL,
    `price` DECIMAL(12, 2) NOT NULL,
    `cost_price` DECIMAL(12, 2) NULL,
    `tax_rate_percent` DECIMAL(5, 2) NOT NULL DEFAULT 5.00,
    `is_veg` BOOLEAN NOT NULL DEFAULT true,
    `is_available` BOOLEAN NOT NULL DEFAULT true,
    `track_inventory` BOOLEAN NOT NULL DEFAULT false,
    `stock_quantity` INTEGER NOT NULL DEFAULT 0,
    `low_stock_threshold` INTEGER NOT NULL DEFAULT 0,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `menu_items_tenant_id_category_id_idx`(`tenant_id`, `category_id`),
    UNIQUE INDEX `menu_items_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `orders` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `order_number` VARCHAR(30) NOT NULL,
    `user_id` VARCHAR(30) NULL,
    `branch_id` VARCHAR(30) NOT NULL,
    `booking_id` VARCHAR(30) NULL,
    `session_id` VARCHAR(30) NULL,
    `status` ENUM('PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'SERVED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
    `source` ENUM('ONLINE', 'POS', 'IN_SESSION') NOT NULL,
    `subtotal` DECIMAL(12, 2) NOT NULL,
    `tax_total` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `discount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `total` DECIMAL(12, 2) NOT NULL,
    `amount_paid` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `notes` VARCHAR(500) NULL,
    `created_by_id` VARCHAR(30) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `orders_tenant_id_branch_id_status_idx`(`tenant_id`, `branch_id`, `status`),
    UNIQUE INDEX `orders_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `orders_tenant_id_order_number_key`(`tenant_id`, `order_number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `order_items` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `order_id` VARCHAR(30) NOT NULL,
    `menu_item_id` VARCHAR(30) NOT NULL,
    `name_snapshot` VARCHAR(120) NOT NULL,
    `unit_price` DECIMAL(12, 2) NOT NULL,
    `quantity` SMALLINT NOT NULL,
    `tax_rate_percent` DECIMAL(5, 2) NOT NULL,
    `line_total` DECIMAL(12, 2) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `order_items_tenant_id_order_id_idx`(`tenant_id`, `order_id`),
    UNIQUE INDEX `order_items_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `inventory_logs` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `menu_item_id` VARCHAR(30) NOT NULL,
    `order_id` VARCHAR(30) NULL,
    `type` ENUM('PURCHASE', 'SALE', 'ADJUSTMENT', 'WASTAGE', 'RETURN') NOT NULL,
    `quantity_delta` INTEGER NOT NULL,
    `balance_after` INTEGER NOT NULL,
    `unit_cost` DECIMAL(12, 2) NULL,
    `reason` VARCHAR(255) NULL,
    `actor_id` VARCHAR(30) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `inventory_logs_tenant_id_menu_item_id_created_at_idx`(`tenant_id`, `menu_item_id`, `created_at`),
    UNIQUE INDEX `inventory_logs_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `payments` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `purpose` ENUM('BOOKING', 'ORDER', 'MEMBERSHIP', 'WALLET_TOPUP', 'TOURNAMENT', 'POS') NOT NULL,
    `method` ENUM('CASH', 'UPI', 'CARD', 'WALLET', 'ONLINE') NOT NULL,
    `provider` ENUM('RAZORPAY', 'MANUAL', 'WALLET') NOT NULL,
    `status` ENUM('CREATED', 'PENDING', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED') NOT NULL DEFAULT 'CREATED',
    `booking_id` VARCHAR(30) NULL,
    `order_id` VARCHAR(30) NULL,
    `user_id` VARCHAR(30) NULL,
    `shift_id` VARCHAR(30) NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `amount_refunded` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `currency` CHAR(3) NOT NULL DEFAULT 'INR',
    `provider_order_id` VARCHAR(60) NULL,
    `provider_payment_id` VARCHAR(60) NULL,
    `captured_at` DATETIME(3) NULL,
    `failed_at` DATETIME(3) NULL,
    `failure_reason` VARCHAR(500) NULL,
    `received_by_id` VARCHAR(30) NULL,
    `metadata` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `payments_provider_order_id_key`(`provider_order_id`),
    UNIQUE INDEX `payments_provider_payment_id_key`(`provider_payment_id`),
    INDEX `payments_tenant_id_booking_id_idx`(`tenant_id`, `booking_id`),
    INDEX `payments_tenant_id_status_created_at_idx`(`tenant_id`, `status`, `created_at`),
    UNIQUE INDEX `payments_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `payment_attempts` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `payment_id` VARCHAR(30) NOT NULL,
    `attempt_no` SMALLINT NOT NULL,
    `status` ENUM('CREATED', 'PENDING', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED') NOT NULL,
    `provider_order_id` VARCHAR(60) NULL,
    `provider_payment_id` VARCHAR(60) NULL,
    `error_code` VARCHAR(80) NULL,
    `error_description` VARCHAR(500) NULL,
    `raw` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `payment_attempts_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `payment_attempts_tenant_id_payment_id_attempt_no_key`(`tenant_id`, `payment_id`, `attempt_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `webhook_events` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `provider` ENUM('RAZORPAY', 'MANUAL', 'WALLET') NOT NULL,
    `event_id` VARCHAR(100) NOT NULL,
    `event_type` VARCHAR(80) NOT NULL,
    `signature_valid` BOOLEAN NOT NULL,
    `payload` JSON NOT NULL,
    `status` ENUM('RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED') NOT NULL DEFAULT 'RECEIVED',
    `attempts` SMALLINT NOT NULL DEFAULT 0,
    `error` VARCHAR(1000) NULL,
    `received_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `processed_at` DATETIME(3) NULL,

    INDEX `webhook_events_tenant_id_status_received_at_idx`(`tenant_id`, `status`, `received_at`),
    UNIQUE INDEX `webhook_events_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `webhook_events_tenant_id_provider_event_id_key`(`tenant_id`, `provider`, `event_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `refunds` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `payment_id` VARCHAR(30) NOT NULL,
    `booking_id` VARCHAR(30) NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `status` ENUM('PENDING', 'PROCESSED', 'FAILED') NOT NULL DEFAULT 'PENDING',
    `provider_refund_id` VARCHAR(60) NULL,
    `idempotency_key` VARCHAR(64) NOT NULL,
    `initiated_by_id` VARCHAR(30) NULL,
    `failure_reason` VARCHAR(500) NULL,
    `processed_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `refunds_provider_refund_id_key`(`provider_refund_id`),
    INDEX `refunds_tenant_id_payment_id_idx`(`tenant_id`, `payment_id`),
    UNIQUE INDEX `refunds_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `refunds_tenant_id_idempotency_key_key`(`tenant_id`, `idempotency_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `loyalty_transactions` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `user_id` VARCHAR(30) NOT NULL,
    `type` ENUM('EARN', 'REDEEM', 'EXPIRE', 'ADJUST', 'REVERSAL') NOT NULL,
    `points` INTEGER NOT NULL,
    `balance_after` INTEGER NOT NULL,
    `booking_id` VARCHAR(30) NULL,
    `order_id` VARCHAR(30) NULL,
    `reason` VARCHAR(255) NULL,
    `expires_at` DATETIME(3) NULL,
    `actor_id` VARCHAR(30) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `loyalty_transactions_tenant_id_user_id_created_at_idx`(`tenant_id`, `user_id`, `created_at`),
    UNIQUE INDEX `loyalty_transactions_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `wallet_transactions` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `user_id` VARCHAR(30) NOT NULL,
    `type` ENUM('TOPUP', 'DEBIT', 'REFUND', 'CASHBACK', 'ADJUST') NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `balance_after` DECIMAL(12, 2) NOT NULL,
    `payment_id` VARCHAR(30) NULL,
    `booking_id` VARCHAR(30) NULL,
    `reason` VARCHAR(255) NULL,
    `idempotency_key` VARCHAR(64) NOT NULL,
    `actor_id` VARCHAR(30) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `wallet_transactions_tenant_id_user_id_created_at_idx`(`tenant_id`, `user_id`, `created_at`),
    UNIQUE INDEX `wallet_transactions_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `wallet_transactions_tenant_id_idempotency_key_key`(`tenant_id`, `idempotency_key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `membership_plans` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `description` VARCHAR(1000) NULL,
    `price` DECIMAL(12, 2) NOT NULL,
    `duration_days` SMALLINT NOT NULL,
    `discount_percent` DECIMAL(5, 2) NOT NULL DEFAULT 0.00,
    `included_hours` DECIMAL(8, 2) NOT NULL DEFAULT 0.00,
    `benefits` JSON NOT NULL,
    `terms` TEXT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `membership_plans_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `user_memberships` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `user_id` VARCHAR(30) NOT NULL,
    `membership_plan_id` VARCHAR(30) NOT NULL,
    `payment_id` VARCHAR(30) NULL,
    `status` ENUM('ACTIVE', 'EXPIRED', 'CANCELLED') NOT NULL DEFAULT 'ACTIVE',
    `starts_at` DATETIME(3) NOT NULL,
    `ends_at` DATETIME(3) NOT NULL,
    `hours_remaining` DECIMAL(8, 2) NOT NULL DEFAULT 0.00,
    `price_snapshot` DECIMAL(12, 2) NOT NULL,
    `cancelled_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `user_memberships_tenant_id_user_id_status_idx`(`tenant_id`, `user_id`, `status`),
    UNIQUE INDEX `user_memberships_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `coupons` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `description` VARCHAR(500) NULL,
    `type` ENUM('PERCENT', 'FLAT') NOT NULL,
    `value` DECIMAL(12, 2) NOT NULL,
    `max_discount` DECIMAL(12, 2) NULL,
    `min_order_amount` DECIMAL(12, 2) NULL,
    `scope` ENUM('BOOKING', 'FOOD', 'ANY') NOT NULL DEFAULT 'BOOKING',
    `first_booking_only` BOOLEAN NOT NULL DEFAULT false,
    `valid_from` DATETIME(3) NULL,
    `valid_to` DATETIME(3) NULL,
    `usage_limit` INTEGER NULL,
    `per_user_limit` INTEGER NULL DEFAULT 1,
    `used_count` INTEGER NOT NULL DEFAULT 0,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `coupons_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `coupons_tenant_id_code_key`(`tenant_id`, `code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `coupon_redemptions` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `coupon_id` VARCHAR(30) NOT NULL,
    `user_id` VARCHAR(30) NOT NULL,
    `booking_id` VARCHAR(30) NULL,
    `order_id` VARCHAR(30) NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `coupon_redemptions_tenant_id_coupon_id_user_id_idx`(`tenant_id`, `coupon_id`, `user_id`),
    UNIQUE INDEX `coupon_redemptions_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `coupon_redemptions_tenant_id_coupon_id_booking_id_key`(`tenant_id`, `coupon_id`, `booking_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tournaments` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `branch_id` VARCHAR(30) NULL,
    `game_id` VARCHAR(30) NULL,
    `title` VARCHAR(150) NOT NULL,
    `slug` VARCHAR(160) NOT NULL,
    `banner_url` VARCHAR(500) NULL,
    `description` TEXT NULL,
    `rules` TEXT NULL,
    `format` ENUM('SOLO', 'TEAM') NOT NULL DEFAULT 'SOLO',
    `team_size` TINYINT NOT NULL DEFAULT 1,
    `entry_fee` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `prize_info` JSON NOT NULL,
    `max_slots` SMALLINT NOT NULL,
    `registered_count` SMALLINT NOT NULL DEFAULT 0,
    `registration_opens_at` DATETIME(3) NULL,
    `registration_closes_at` DATETIME(3) NOT NULL,
    `starts_at` DATETIME(3) NOT NULL,
    `ends_at` DATETIME(3) NULL,
    `status` ENUM('DRAFT', 'PUBLISHED', 'REGISTRATION_CLOSED', 'ONGOING', 'COMPLETED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `tournaments_tenant_id_status_starts_at_idx`(`tenant_id`, `status`, `starts_at`),
    UNIQUE INDEX `tournaments_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `tournaments_tenant_id_slug_key`(`tenant_id`, `slug`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tournament_teams` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `tournament_id` VARCHAR(30) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `captain_user_id` VARCHAR(30) NOT NULL,
    `members` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tournament_teams_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `tournament_teams_tenant_id_tournament_id_name_key`(`tenant_id`, `tournament_id`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tournament_registrations` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `tournament_id` VARCHAR(30) NOT NULL,
    `user_id` VARCHAR(30) NOT NULL,
    `team_id` VARCHAR(30) NULL,
    `payment_id` VARCHAR(30) NULL,
    `status` ENUM('PENDING_PAYMENT', 'CONFIRMED', 'WAITLISTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING_PAYMENT',
    `gamer_tag` VARCHAR(60) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `tournament_registrations_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `tournament_registrations_tenant_id_tournament_id_user_id_key`(`tenant_id`, `tournament_id`, `user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `event_packages` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `type` ENUM('BIRTHDAY', 'CORPORATE', 'GROUP', 'PRIVATE', 'EDUCATION') NOT NULL,
    `title` VARCHAR(150) NOT NULL,
    `slug` VARCHAR(160) NOT NULL,
    `description` TEXT NULL,
    `price_from` DECIMAL(12, 2) NOT NULL,
    `inclusions` JSON NOT NULL,
    `gallery` JSON NOT NULL,
    `min_guests` SMALLINT NULL,
    `max_guests` SMALLINT NULL,
    `duration_minutes` SMALLINT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `event_packages_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `event_packages_tenant_id_slug_key`(`tenant_id`, `slug`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `event_enquiries` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `event_package_id` VARCHAR(30) NULL,
    `branch_id` VARCHAR(30) NULL,
    `name` VARCHAR(120) NOT NULL,
    `phone` VARCHAR(20) NOT NULL,
    `email` VARCHAR(190) NULL,
    `preferred_date` DATE NULL,
    `guests` SMALLINT NULL,
    `message` TEXT NULL,
    `status` ENUM('NEW', 'CONTACTED', 'CONVERTED', 'CLOSED') NOT NULL DEFAULT 'NEW',
    `assigned_to_id` VARCHAR(30) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `event_enquiries_tenant_id_status_created_at_idx`(`tenant_id`, `status`, `created_at`),
    UNIQUE INDEX `event_enquiries_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `reviews` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `user_id` VARCHAR(30) NOT NULL,
    `booking_id` VARCHAR(30) NOT NULL,
    `rating` TINYINT NOT NULL,
    `comment` TEXT NULL,
    `status` ENUM('PENDING', 'PUBLISHED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
    `published_at` DATETIME(3) NULL,
    `moderated_by_id` VARCHAR(30) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `reviews_tenant_id_status_published_at_idx`(`tenant_id`, `status`, `published_at`),
    UNIQUE INDEX `reviews_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `reviews_tenant_id_booking_id_key`(`tenant_id`, `booking_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `waitlist` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `user_id` VARCHAR(30) NULL,
    `branch_id` VARCHAR(30) NOT NULL,
    `station_id` VARCHAR(30) NULL,
    `console_type` ENUM('PS4', 'PS5', 'PS5_PRO', 'PC', 'VR', 'RACING_SIM') NULL,
    `desired_start_at` DATETIME(3) NOT NULL,
    `duration_minutes` SMALLINT NOT NULL,
    `players` TINYINT NOT NULL DEFAULT 1,
    `phone` VARCHAR(20) NOT NULL,
    `status` ENUM('WAITING', 'NOTIFIED', 'CONVERTED', 'EXPIRED', 'CANCELLED') NOT NULL DEFAULT 'WAITING',
    `notified_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `waitlist_tenant_id_branch_id_status_desired_start_at_idx`(`tenant_id`, `branch_id`, `status`, `desired_start_at`),
    UNIQUE INDEX `waitlist_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `staff` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `user_id` VARCHAR(30) NOT NULL,
    `role` ENUM('OWNER', 'MANAGER', 'STAFF') NOT NULL,
    `employee_code` VARCHAR(30) NULL,
    `all_branches` BOOLEAN NOT NULL DEFAULT false,
    `permissions` JSON NOT NULL,
    `recovery_email` VARCHAR(190) NULL,
    `totp_secret_enc` VARCHAR(255) NULL,
    `totp_enabled_at` DATETIME(3) NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `staff_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `staff_tenant_id_user_id_key`(`tenant_id`, `user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `staff_branches` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `staff_id` VARCHAR(30) NOT NULL,
    `branch_id` VARCHAR(30) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `staff_branches_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `staff_branches_tenant_id_staff_id_branch_id_key`(`tenant_id`, `staff_id`, `branch_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `staff_shifts` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `staff_id` VARCHAR(30) NOT NULL,
    `branch_id` VARCHAR(30) NOT NULL,
    `status` ENUM('OPEN', 'CLOSED') NOT NULL DEFAULT 'OPEN',
    `opened_at` DATETIME(3) NOT NULL,
    `closed_at` DATETIME(3) NULL,
    `opening_cash` DECIMAL(12, 2) NOT NULL,
    `expected_closing_cash` DECIMAL(12, 2) NULL,
    `actual_closing_cash` DECIMAL(12, 2) NULL,
    `variance` DECIMAL(12, 2) NULL,
    `notes` VARCHAR(1000) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `staff_shifts_tenant_id_branch_id_status_idx`(`tenant_id`, `branch_id`, `status`),
    UNIQUE INDEX `staff_shifts_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `staff_attendance` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `staff_id` VARCHAR(30) NOT NULL,
    `branch_id` VARCHAR(30) NOT NULL,
    `date` DATE NOT NULL,
    `status` ENUM('PRESENT', 'ABSENT', 'LEAVE', 'HALF_DAY') NOT NULL DEFAULT 'PRESENT',
    `clock_in_at` DATETIME(3) NULL,
    `clock_out_at` DATETIME(3) NULL,
    `notes` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `staff_attendance_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `staff_attendance_tenant_id_staff_id_date_key`(`tenant_id`, `staff_id`, `date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notifications` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `user_id` VARCHAR(30) NULL,
    `staff_id` VARCHAR(30) NULL,
    `channel` ENUM('WHATSAPP', 'EMAIL', 'SMS', 'IN_APP') NOT NULL,
    `template_key` VARCHAR(80) NULL,
    `title` VARCHAR(200) NOT NULL,
    `body` TEXT NOT NULL,
    `data` JSON NULL,
    `status` ENUM('QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'SKIPPED') NOT NULL DEFAULT 'QUEUED',
    `read_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `notifications_tenant_id_user_id_created_at_idx`(`tenant_id`, `user_id`, `created_at`),
    UNIQUE INDEX `notifications_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notification_templates` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `key` VARCHAR(80) NOT NULL,
    `channel` ENUM('WHATSAPP', 'EMAIL', 'SMS', 'IN_APP') NOT NULL,
    `locale` VARCHAR(10) NOT NULL,
    `category` ENUM('AUTHENTICATION', 'UTILITY', 'MARKETING') NOT NULL,
    `provider_template_name` VARCHAR(120) NULL,
    `body` TEXT NOT NULL,
    `variables` JSON NOT NULL,
    `is_active` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `notification_templates_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `notification_templates_tenant_id_key_channel_locale_key`(`tenant_id`, `key`, `channel`, `locale`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notification_logs` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `notification_id` VARCHAR(30) NULL,
    `channel` ENUM('WHATSAPP', 'EMAIL', 'SMS', 'IN_APP') NOT NULL,
    `recipient` VARCHAR(190) NOT NULL,
    `template_key` VARCHAR(80) NULL,
    `provider_message_id` VARCHAR(120) NULL,
    `status` ENUM('QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'SKIPPED') NOT NULL,
    `attempt` SMALLINT NOT NULL DEFAULT 1,
    `error` VARCHAR(1000) NULL,
    `payload` JSON NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `notification_logs_provider_message_id_key`(`provider_message_id`),
    INDEX `notification_logs_tenant_id_status_created_at_idx`(`tenant_id`, `status`, `created_at`),
    UNIQUE INDEX `notification_logs_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `tax_invoices` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `invoice_number` VARCHAR(30) NOT NULL,
    `branch_id` VARCHAR(30) NOT NULL,
    `booking_id` VARCHAR(30) NULL,
    `order_id` VARCHAR(30) NULL,
    `payment_id` VARCHAR(30) NULL,
    `user_id` VARCHAR(30) NULL,
    `seller_gstin` VARCHAR(15) NULL,
    `buyer_gstin` VARCHAR(15) NULL,
    `buyer_name` VARCHAR(200) NULL,
    `place_of_supply` VARCHAR(60) NOT NULL,
    `subtotal` DECIMAL(12, 2) NOT NULL,
    `cgst` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `sgst` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `igst` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `total` DECIMAL(12, 2) NOT NULL,
    `lines` JSON NOT NULL,
    `status` ENUM('ISSUED', 'CANCELLED') NOT NULL DEFAULT 'ISSUED',
    `pdf_storage_key` VARCHAR(500) NULL,
    `issued_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `tax_invoices_tenant_id_issued_at_idx`(`tenant_id`, `issued_at`),
    UNIQUE INDEX `tax_invoices_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `tax_invoices_tenant_id_invoice_number_key`(`tenant_id`, `invoice_number`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `expenses` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `branch_id` VARCHAR(30) NOT NULL,
    `category` VARCHAR(80) NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `tax_amount` DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
    `vendor` VARCHAR(150) NULL,
    `description` VARCHAR(1000) NULL,
    `incurred_on` DATE NOT NULL,
    `payment_method` ENUM('CASH', 'UPI', 'CARD', 'WALLET', 'ONLINE') NOT NULL,
    `receipt_key` VARCHAR(500) NULL,
    `created_by_id` VARCHAR(30) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `expenses_tenant_id_branch_id_incurred_on_idx`(`tenant_id`, `branch_id`, `incurred_on`),
    UNIQUE INDEX `expenses_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `cash_transactions` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `branch_id` VARCHAR(30) NOT NULL,
    `shift_id` VARCHAR(30) NULL,
    `payment_id` VARCHAR(30) NULL,
    `type` ENUM('OPENING', 'SALE', 'REFUND', 'PAYOUT', 'DEPOSIT', 'ADJUSTMENT', 'CLOSING') NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `reason` VARCHAR(255) NULL,
    `created_by_id` VARCHAR(30) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `cash_transactions_tenant_id_shift_id_idx`(`tenant_id`, `shift_id`),
    INDEX `cash_transactions_tenant_id_branch_id_created_at_idx`(`tenant_id`, `branch_id`, `created_at`),
    UNIQUE INDEX `cash_transactions_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `site_content` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `key` VARCHAR(80) NOT NULL,
    `locale` VARCHAR(10) NOT NULL DEFAULT 'en',
    `draft` JSON NOT NULL,
    `published` JSON NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `published_at` DATETIME(3) NULL,
    `updated_by_id` VARCHAR(30) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `site_content_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `site_content_tenant_id_key_locale_key`(`tenant_id`, `key`, `locale`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `blog_posts` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `slug` VARCHAR(160) NOT NULL,
    `locale` VARCHAR(10) NOT NULL DEFAULT 'en',
    `title` VARCHAR(200) NOT NULL,
    `excerpt` VARCHAR(500) NULL,
    `content` LONGTEXT NOT NULL,
    `cover_image_url` VARCHAR(500) NULL,
    `category` VARCHAR(80) NULL,
    `tags` JSON NOT NULL,
    `author_name` VARCHAR(120) NOT NULL,
    `author_staff_id` VARCHAR(30) NULL,
    `status` ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    `published_at` DATETIME(3) NULL,
    `seo_title` VARCHAR(200) NULL,
    `seo_description` VARCHAR(320) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `blog_posts_tenant_id_status_published_at_idx`(`tenant_id`, `status`, `published_at`),
    UNIQUE INDEX `blog_posts_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `blog_posts_tenant_id_slug_locale_key`(`tenant_id`, `slug`, `locale`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `gallery` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `branch_id` VARCHAR(30) NULL,
    `file_upload_id` VARCHAR(30) NULL,
    `category` ENUM('INTERIOR', 'STATIONS', 'TOURNAMENTS', 'EVENTS', 'CUSTOMERS') NOT NULL,
    `title` VARCHAR(150) NULL,
    `alt_text` VARCHAR(200) NOT NULL,
    `image_url` VARCHAR(500) NOT NULL,
    `sort_order` INTEGER NOT NULL DEFAULT 0,
    `is_published` BOOLEAN NOT NULL DEFAULT true,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,

    INDEX `gallery_tenant_id_category_sort_order_idx`(`tenant_id`, `category`, `sort_order`),
    UNIQUE INDEX `gallery_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `file_uploads` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `storage_key` VARCHAR(500) NOT NULL,
    `original_name` VARCHAR(255) NOT NULL,
    `mime_type` VARCHAR(100) NOT NULL,
    `size_bytes` INTEGER NOT NULL,
    `width` INTEGER NULL,
    `height` INTEGER NULL,
    `variants` JSON NOT NULL,
    `purpose` VARCHAR(60) NOT NULL,
    `uploaded_by_id` VARCHAR(30) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `file_uploads_storage_key_key`(`storage_key`),
    INDEX `file_uploads_tenant_id_purpose_idx`(`tenant_id`, `purpose`),
    UNIQUE INDEX `file_uploads_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `audit_logs` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `actor_type` ENUM('CUSTOMER', 'STAFF', 'PLATFORM_ADMIN', 'SYSTEM', 'WEBHOOK') NOT NULL,
    `actor_id` VARCHAR(30) NULL,
    `impersonator_id` VARCHAR(30) NULL,
    `action` VARCHAR(100) NOT NULL,
    `entity_type` VARCHAR(60) NOT NULL,
    `entity_id` VARCHAR(60) NULL,
    `before` JSON NULL,
    `after` JSON NULL,
    `ip` VARCHAR(45) NULL,
    `user_agent` VARCHAR(255) NULL,
    `request_id` VARCHAR(64) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `audit_logs_tenant_id_entity_type_entity_id_idx`(`tenant_id`, `entity_type`, `entity_id`),
    INDEX `audit_logs_tenant_id_created_at_idx`(`tenant_id`, `created_at`),
    UNIQUE INDEX `audit_logs_tenant_id_id_key`(`tenant_id`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `idempotency_keys` (
    `id` VARCHAR(30) NOT NULL,
    `tenant_id` VARCHAR(30) NOT NULL,
    `scope` VARCHAR(80) NOT NULL,
    `key` VARCHAR(100) NOT NULL,
    `request_hash` CHAR(64) NOT NULL,
    `response_status` SMALLINT NULL,
    `response_body` JSON NULL,
    `locked_until` DATETIME(3) NULL,
    `expires_at` DATETIME(3) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `idempotency_keys_expires_at_idx`(`expires_at`),
    UNIQUE INDEX `idempotency_keys_tenant_id_id_key`(`tenant_id`, `id`),
    UNIQUE INDEX `idempotency_keys_tenant_id_scope_key_key`(`tenant_id`, `scope`, `key`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `tenants` ADD CONSTRAINT `tenants_plan_id_fkey` FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tenant_subscriptions` ADD CONSTRAINT `tenant_subscriptions_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tenant_subscriptions` ADD CONSTRAINT `tenant_subscriptions_plan_id_fkey` FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `platform_admins` ADD CONSTRAINT `platform_admins_role_id_fkey` FOREIGN KEY (`role_id`) REFERENCES `platform_roles`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `platform_audit_logs` ADD CONSTRAINT `platform_audit_logs_admin_id_fkey` FOREIGN KEY (`admin_id`) REFERENCES `platform_admins`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tenant_domains` ADD CONSTRAINT `tenant_domains_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tenant_integrations` ADD CONSTRAINT `tenant_integrations_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `number_sequences` ADD CONSTRAINT `number_sequences_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `branches` ADD CONSTRAINT `branches_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stations` ADD CONSTRAINT `stations_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `stations` ADD CONSTRAINT `stations_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `station_maintenance` ADD CONSTRAINT `station_maintenance_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `station_maintenance` ADD CONSTRAINT `station_maintenance_tenant_id_station_id_fkey` FOREIGN KEY (`tenant_id`, `station_id`) REFERENCES `stations`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `pricing_rules` ADD CONSTRAINT `pricing_rules_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `pricing_rules` ADD CONSTRAINT `pricing_rules_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `pricing_rules` ADD CONSTRAINT `pricing_rules_tenant_id_station_id_fkey` FOREIGN KEY (`tenant_id`, `station_id`) REFERENCES `stations`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `holidays` ADD CONSTRAINT `holidays_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `holidays` ADD CONSTRAINT `holidays_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `users` ADD CONSTRAINT `users_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `users` ADD CONSTRAINT `users_tenant_id_referred_by_id_fkey` FOREIGN KEY (`tenant_id`, `referred_by_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `user_sessions` ADD CONSTRAINT `user_sessions_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_sessions` ADD CONSTRAINT `user_sessions_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `refresh_tokens` ADD CONSTRAINT `refresh_tokens_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `refresh_tokens` ADD CONSTRAINT `refresh_tokens_tenant_id_session_id_fkey` FOREIGN KEY (`tenant_id`, `session_id`) REFERENCES `user_sessions`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `otp_requests` ADD CONSTRAINT `otp_requests_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `games` ADD CONSTRAINT `games_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `station_games` ADD CONSTRAINT `station_games_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `station_games` ADD CONSTRAINT `station_games_tenant_id_station_id_fkey` FOREIGN KEY (`tenant_id`, `station_id`) REFERENCES `stations`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `station_games` ADD CONSTRAINT `station_games_tenant_id_game_id_fkey` FOREIGN KEY (`tenant_id`, `game_id`) REFERENCES `games`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `bookings` ADD CONSTRAINT `bookings_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `bookings` ADD CONSTRAINT `bookings_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `bookings` ADD CONSTRAINT `bookings_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `bookings` ADD CONSTRAINT `bookings_tenant_id_station_id_fkey` FOREIGN KEY (`tenant_id`, `station_id`) REFERENCES `stations`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `bookings` ADD CONSTRAINT `bookings_tenant_id_coupon_id_fkey` FOREIGN KEY (`tenant_id`, `coupon_id`) REFERENCES `coupons`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `booking_slots` ADD CONSTRAINT `booking_slots_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `booking_slots` ADD CONSTRAINT `booking_slots_tenant_id_station_id_fkey` FOREIGN KEY (`tenant_id`, `station_id`) REFERENCES `stations`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `booking_slots` ADD CONSTRAINT `booking_slots_tenant_id_booking_id_fkey` FOREIGN KEY (`tenant_id`, `booking_id`) REFERENCES `bookings`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `booking_status_history` ADD CONSTRAINT `booking_status_history_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `booking_status_history` ADD CONSTRAINT `booking_status_history_tenant_id_booking_id_fkey` FOREIGN KEY (`tenant_id`, `booking_id`) REFERENCES `bookings`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sessions` ADD CONSTRAINT `sessions_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sessions` ADD CONSTRAINT `sessions_tenant_id_booking_id_fkey` FOREIGN KEY (`tenant_id`, `booking_id`) REFERENCES `bookings`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sessions` ADD CONSTRAINT `sessions_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sessions` ADD CONSTRAINT `sessions_tenant_id_station_id_fkey` FOREIGN KEY (`tenant_id`, `station_id`) REFERENCES `stations`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `sessions` ADD CONSTRAINT `sessions_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `session_events` ADD CONSTRAINT `session_events_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `session_events` ADD CONSTRAINT `session_events_tenant_id_session_id_fkey` FOREIGN KEY (`tenant_id`, `session_id`) REFERENCES `sessions`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `menu_categories` ADD CONSTRAINT `menu_categories_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `menu_items` ADD CONSTRAINT `menu_items_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `menu_items` ADD CONSTRAINT `menu_items_tenant_id_category_id_fkey` FOREIGN KEY (`tenant_id`, `category_id`) REFERENCES `menu_categories`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `orders` ADD CONSTRAINT `orders_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `orders` ADD CONSTRAINT `orders_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `orders` ADD CONSTRAINT `orders_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `orders` ADD CONSTRAINT `orders_tenant_id_booking_id_fkey` FOREIGN KEY (`tenant_id`, `booking_id`) REFERENCES `bookings`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `orders` ADD CONSTRAINT `orders_tenant_id_session_id_fkey` FOREIGN KEY (`tenant_id`, `session_id`) REFERENCES `sessions`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `order_items` ADD CONSTRAINT `order_items_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `order_items` ADD CONSTRAINT `order_items_tenant_id_order_id_fkey` FOREIGN KEY (`tenant_id`, `order_id`) REFERENCES `orders`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `order_items` ADD CONSTRAINT `order_items_tenant_id_menu_item_id_fkey` FOREIGN KEY (`tenant_id`, `menu_item_id`) REFERENCES `menu_items`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `inventory_logs` ADD CONSTRAINT `inventory_logs_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `inventory_logs` ADD CONSTRAINT `inventory_logs_tenant_id_menu_item_id_fkey` FOREIGN KEY (`tenant_id`, `menu_item_id`) REFERENCES `menu_items`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `inventory_logs` ADD CONSTRAINT `inventory_logs_tenant_id_order_id_fkey` FOREIGN KEY (`tenant_id`, `order_id`) REFERENCES `orders`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_tenant_id_booking_id_fkey` FOREIGN KEY (`tenant_id`, `booking_id`) REFERENCES `bookings`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_tenant_id_order_id_fkey` FOREIGN KEY (`tenant_id`, `order_id`) REFERENCES `orders`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_tenant_id_shift_id_fkey` FOREIGN KEY (`tenant_id`, `shift_id`) REFERENCES `staff_shifts`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `payment_attempts` ADD CONSTRAINT `payment_attempts_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payment_attempts` ADD CONSTRAINT `payment_attempts_tenant_id_payment_id_fkey` FOREIGN KEY (`tenant_id`, `payment_id`) REFERENCES `payments`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `webhook_events` ADD CONSTRAINT `webhook_events_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `refunds` ADD CONSTRAINT `refunds_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `refunds` ADD CONSTRAINT `refunds_tenant_id_payment_id_fkey` FOREIGN KEY (`tenant_id`, `payment_id`) REFERENCES `payments`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `refunds` ADD CONSTRAINT `refunds_tenant_id_booking_id_fkey` FOREIGN KEY (`tenant_id`, `booking_id`) REFERENCES `bookings`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `loyalty_transactions` ADD CONSTRAINT `loyalty_transactions_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `loyalty_transactions` ADD CONSTRAINT `loyalty_transactions_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `loyalty_transactions` ADD CONSTRAINT `loyalty_transactions_tenant_id_booking_id_fkey` FOREIGN KEY (`tenant_id`, `booking_id`) REFERENCES `bookings`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `loyalty_transactions` ADD CONSTRAINT `loyalty_transactions_tenant_id_order_id_fkey` FOREIGN KEY (`tenant_id`, `order_id`) REFERENCES `orders`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `wallet_transactions` ADD CONSTRAINT `wallet_transactions_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `wallet_transactions` ADD CONSTRAINT `wallet_transactions_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `wallet_transactions` ADD CONSTRAINT `wallet_transactions_tenant_id_payment_id_fkey` FOREIGN KEY (`tenant_id`, `payment_id`) REFERENCES `payments`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `wallet_transactions` ADD CONSTRAINT `wallet_transactions_tenant_id_booking_id_fkey` FOREIGN KEY (`tenant_id`, `booking_id`) REFERENCES `bookings`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `membership_plans` ADD CONSTRAINT `membership_plans_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_memberships` ADD CONSTRAINT `user_memberships_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `user_memberships` ADD CONSTRAINT `user_memberships_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `user_memberships` ADD CONSTRAINT `user_memberships_tenant_id_membership_plan_id_fkey` FOREIGN KEY (`tenant_id`, `membership_plan_id`) REFERENCES `membership_plans`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `user_memberships` ADD CONSTRAINT `user_memberships_tenant_id_payment_id_fkey` FOREIGN KEY (`tenant_id`, `payment_id`) REFERENCES `payments`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `coupons` ADD CONSTRAINT `coupons_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `coupon_redemptions` ADD CONSTRAINT `coupon_redemptions_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `coupon_redemptions` ADD CONSTRAINT `coupon_redemptions_tenant_id_coupon_id_fkey` FOREIGN KEY (`tenant_id`, `coupon_id`) REFERENCES `coupons`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `coupon_redemptions` ADD CONSTRAINT `coupon_redemptions_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `coupon_redemptions` ADD CONSTRAINT `coupon_redemptions_tenant_id_booking_id_fkey` FOREIGN KEY (`tenant_id`, `booking_id`) REFERENCES `bookings`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `coupon_redemptions` ADD CONSTRAINT `coupon_redemptions_tenant_id_order_id_fkey` FOREIGN KEY (`tenant_id`, `order_id`) REFERENCES `orders`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tournaments` ADD CONSTRAINT `tournaments_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tournaments` ADD CONSTRAINT `tournaments_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tournaments` ADD CONSTRAINT `tournaments_tenant_id_game_id_fkey` FOREIGN KEY (`tenant_id`, `game_id`) REFERENCES `games`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tournament_teams` ADD CONSTRAINT `tournament_teams_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tournament_teams` ADD CONSTRAINT `tournament_teams_tenant_id_tournament_id_fkey` FOREIGN KEY (`tenant_id`, `tournament_id`) REFERENCES `tournaments`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tournament_teams` ADD CONSTRAINT `tournament_teams_tenant_id_captain_user_id_fkey` FOREIGN KEY (`tenant_id`, `captain_user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tournament_registrations` ADD CONSTRAINT `tournament_registrations_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tournament_registrations` ADD CONSTRAINT `tournament_registrations_tenant_id_tournament_id_fkey` FOREIGN KEY (`tenant_id`, `tournament_id`) REFERENCES `tournaments`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tournament_registrations` ADD CONSTRAINT `tournament_registrations_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tournament_registrations` ADD CONSTRAINT `tournament_registrations_tenant_id_team_id_fkey` FOREIGN KEY (`tenant_id`, `team_id`) REFERENCES `tournament_teams`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tournament_registrations` ADD CONSTRAINT `tournament_registrations_tenant_id_payment_id_fkey` FOREIGN KEY (`tenant_id`, `payment_id`) REFERENCES `payments`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `event_packages` ADD CONSTRAINT `event_packages_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `event_enquiries` ADD CONSTRAINT `event_enquiries_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `event_enquiries` ADD CONSTRAINT `event_enquiries_tenant_id_event_package_id_fkey` FOREIGN KEY (`tenant_id`, `event_package_id`) REFERENCES `event_packages`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `event_enquiries` ADD CONSTRAINT `event_enquiries_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `event_enquiries` ADD CONSTRAINT `event_enquiries_tenant_id_assigned_to_id_fkey` FOREIGN KEY (`tenant_id`, `assigned_to_id`) REFERENCES `staff`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `reviews` ADD CONSTRAINT `reviews_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `reviews` ADD CONSTRAINT `reviews_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `reviews` ADD CONSTRAINT `reviews_tenant_id_booking_id_fkey` FOREIGN KEY (`tenant_id`, `booking_id`) REFERENCES `bookings`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `waitlist` ADD CONSTRAINT `waitlist_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `waitlist` ADD CONSTRAINT `waitlist_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `waitlist` ADD CONSTRAINT `waitlist_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `waitlist` ADD CONSTRAINT `waitlist_tenant_id_station_id_fkey` FOREIGN KEY (`tenant_id`, `station_id`) REFERENCES `stations`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `staff` ADD CONSTRAINT `staff_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `staff` ADD CONSTRAINT `staff_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `staff_branches` ADD CONSTRAINT `staff_branches_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `staff_branches` ADD CONSTRAINT `staff_branches_tenant_id_staff_id_fkey` FOREIGN KEY (`tenant_id`, `staff_id`) REFERENCES `staff`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `staff_branches` ADD CONSTRAINT `staff_branches_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `staff_shifts` ADD CONSTRAINT `staff_shifts_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `staff_shifts` ADD CONSTRAINT `staff_shifts_tenant_id_staff_id_fkey` FOREIGN KEY (`tenant_id`, `staff_id`) REFERENCES `staff`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `staff_shifts` ADD CONSTRAINT `staff_shifts_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `staff_attendance` ADD CONSTRAINT `staff_attendance_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `staff_attendance` ADD CONSTRAINT `staff_attendance_tenant_id_staff_id_fkey` FOREIGN KEY (`tenant_id`, `staff_id`) REFERENCES `staff`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `staff_attendance` ADD CONSTRAINT `staff_attendance_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_tenant_id_staff_id_fkey` FOREIGN KEY (`tenant_id`, `staff_id`) REFERENCES `staff`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `notification_templates` ADD CONSTRAINT `notification_templates_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notification_logs` ADD CONSTRAINT `notification_logs_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notification_logs` ADD CONSTRAINT `notification_logs_tenant_id_notification_id_fkey` FOREIGN KEY (`tenant_id`, `notification_id`) REFERENCES `notifications`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tax_invoices` ADD CONSTRAINT `tax_invoices_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `tax_invoices` ADD CONSTRAINT `tax_invoices_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tax_invoices` ADD CONSTRAINT `tax_invoices_tenant_id_booking_id_fkey` FOREIGN KEY (`tenant_id`, `booking_id`) REFERENCES `bookings`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tax_invoices` ADD CONSTRAINT `tax_invoices_tenant_id_order_id_fkey` FOREIGN KEY (`tenant_id`, `order_id`) REFERENCES `orders`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tax_invoices` ADD CONSTRAINT `tax_invoices_tenant_id_payment_id_fkey` FOREIGN KEY (`tenant_id`, `payment_id`) REFERENCES `payments`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `tax_invoices` ADD CONSTRAINT `tax_invoices_tenant_id_user_id_fkey` FOREIGN KEY (`tenant_id`, `user_id`) REFERENCES `users`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `expenses` ADD CONSTRAINT `expenses_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `expenses` ADD CONSTRAINT `expenses_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `cash_transactions` ADD CONSTRAINT `cash_transactions_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `cash_transactions` ADD CONSTRAINT `cash_transactions_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `cash_transactions` ADD CONSTRAINT `cash_transactions_tenant_id_shift_id_fkey` FOREIGN KEY (`tenant_id`, `shift_id`) REFERENCES `staff_shifts`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `cash_transactions` ADD CONSTRAINT `cash_transactions_tenant_id_payment_id_fkey` FOREIGN KEY (`tenant_id`, `payment_id`) REFERENCES `payments`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `site_content` ADD CONSTRAINT `site_content_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `blog_posts` ADD CONSTRAINT `blog_posts_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `blog_posts` ADD CONSTRAINT `blog_posts_tenant_id_author_staff_id_fkey` FOREIGN KEY (`tenant_id`, `author_staff_id`) REFERENCES `staff`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `gallery` ADD CONSTRAINT `gallery_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `gallery` ADD CONSTRAINT `gallery_tenant_id_branch_id_fkey` FOREIGN KEY (`tenant_id`, `branch_id`) REFERENCES `branches`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `gallery` ADD CONSTRAINT `gallery_tenant_id_file_upload_id_fkey` FOREIGN KEY (`tenant_id`, `file_upload_id`) REFERENCES `file_uploads`(`tenant_id`, `id`) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE `file_uploads` ADD CONSTRAINT `file_uploads_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `idempotency_keys` ADD CONSTRAINT `idempotency_keys_tenant_id_fkey` FOREIGN KEY (`tenant_id`) REFERENCES `tenants`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written integrity constraints (Prisma does not model CHECK constraints)
-- ---------------------------------------------------------------------------
ALTER TABLE `bookings`
  ADD CONSTRAINT `bookings_time_order_chk` CHECK (`end_at` > `start_at`),
  ADD CONSTRAINT `bookings_duration_chk` CHECK (`duration_minutes` > 0 AND MOD(`duration_minutes`, 15) = 0),
  ADD CONSTRAINT `bookings_players_chk` CHECK (`players` >= 1),
  ADD CONSTRAINT `bookings_money_chk` CHECK (`subtotal` >= 0 AND `total` >= 0 AND `amount_paid` >= 0 AND `amount_refunded` >= 0 AND `amount_refunded` <= `amount_paid` AND `advance_required` >= 0);

ALTER TABLE `booking_slots`
  ADD CONSTRAINT `booking_slots_grid_chk` CHECK (MOD(MINUTE(`slot_start`), 15) = 0 AND SECOND(`slot_start`) = 0);

ALTER TABLE `payments`
  ADD CONSTRAINT `payments_amount_chk` CHECK (`amount` > 0 AND `amount_refunded` >= 0 AND `amount_refunded` <= `amount`);

ALTER TABLE `refunds`
  ADD CONSTRAINT `refunds_amount_chk` CHECK (`amount` > 0);

ALTER TABLE `reviews`
  ADD CONSTRAINT `reviews_rating_chk` CHECK (`rating` BETWEEN 1 AND 5);

ALTER TABLE `stations`
  ADD CONSTRAINT `stations_price_chk` CHECK (`base_price_per_hour` >= 0 AND `max_players` >= 1);

ALTER TABLE `pricing_rules`
  ADD CONSTRAINT `pricing_rules_window_chk` CHECK (`start_minute` >= 0 AND `end_minute` <= 1440 AND `end_minute` > `start_minute` AND `price_per_hour` >= 0);

ALTER TABLE `menu_items`
  ADD CONSTRAINT `menu_items_price_chk` CHECK (`price` >= 0 AND (`cost_price` IS NULL OR `cost_price` >= 0));

ALTER TABLE `order_items`
  ADD CONSTRAINT `order_items_qty_chk` CHECK (`quantity` > 0 AND `unit_price` >= 0);

ALTER TABLE `users`
  ADD CONSTRAINT `users_balances_chk` CHECK (`wallet_balance` >= 0 AND `loyalty_points` >= 0);

ALTER TABLE `tenants`
  ADD CONSTRAINT `tenants_booking_rules_chk` CHECK (
    `slot_increment_minutes` IN (15, 30)
    AND `hold_minutes` BETWEEN 1 AND 60
    AND `min_booking_minutes` > 0
    AND `max_booking_minutes` >= `min_booking_minutes`
    AND `advance_payment_percent` BETWEEN 0 AND 100
    AND `cancellation_refund_percent` BETWEEN 0 AND 100
  );

ALTER TABLE `coupons`
  ADD CONSTRAINT `coupons_value_chk` CHECK (`value` > 0 AND (`type` <> 'PERCENT' OR `value` <= 100));
