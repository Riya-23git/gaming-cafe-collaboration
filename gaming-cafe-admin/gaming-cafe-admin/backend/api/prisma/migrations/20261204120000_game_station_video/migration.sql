-- Optional looping clip per game and per station, uploaded from the admin panel (Games / Stations → Video).
ALTER TABLE `games` ADD COLUMN `video_url` VARCHAR(500) NULL AFTER `cover_image_url`;
ALTER TABLE `stations` ADD COLUMN `video_url` VARCHAR(500) NULL AFTER `images`;
