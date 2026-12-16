-- Game pass: a membership plan sold as a prepaid block of play hours, with one pass key that unlocks a lower price. Additive only.
ALTER TABLE `membership_plans` ADD COLUMN `is_game_pass` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `pass_key` VARCHAR(40) NULL,
    ADD COLUMN `pass_key_price` DECIMAL(12, 2) NULL;
