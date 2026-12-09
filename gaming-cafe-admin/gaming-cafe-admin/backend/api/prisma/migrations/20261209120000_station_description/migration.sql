-- Setup management: optional description for a gaming setup (station). Additive only.
ALTER TABLE `stations` ADD COLUMN `description` VARCHAR(1000) NULL;
