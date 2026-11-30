-- Admin panel sign-in with username + password instead of WhatsApp OTP.
-- All columns are nullable: existing staff keep working until the owner sets their credentials.
ALTER TABLE `staff`
    ADD COLUMN `username` VARCHAR(60) NULL,
    ADD COLUMN `password_hash` VARCHAR(255) NULL,
    ADD COLUMN `password_changed_at` DATETIME(3) NULL;

-- Usernames are unique per cafe (NULLs are allowed many times).
CREATE UNIQUE INDEX `staff_tenant_id_username_key` ON `staff`(`tenant_id`, `username`);
