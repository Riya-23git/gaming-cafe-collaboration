-- Game pass / membership plan: show on the customer website or keep it for the counter only
ALTER TABLE `membership_plans` ADD COLUMN `show_on_site` BOOLEAN NOT NULL DEFAULT true;
