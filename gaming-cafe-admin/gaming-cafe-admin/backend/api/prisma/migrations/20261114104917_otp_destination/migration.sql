-- AlterTable
ALTER TABLE `otp_requests` ADD COLUMN `destination` VARCHAR(190) NULL,
    MODIFY `purpose` ENUM('LOGIN', 'RECOVERY', 'STAFF_LOGIN', 'EMAIL_VERIFY') NOT NULL;
