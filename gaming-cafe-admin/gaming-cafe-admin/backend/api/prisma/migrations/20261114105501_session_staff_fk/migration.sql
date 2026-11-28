-- CreateIndex
CREATE INDEX `user_sessions_tenant_id_staff_id_idx` ON `user_sessions`(`tenant_id`, `staff_id`);

-- AddForeignKey
ALTER TABLE `user_sessions` ADD CONSTRAINT `user_sessions_tenant_id_staff_id_fkey` FOREIGN KEY (`tenant_id`, `staff_id`) REFERENCES `staff`(`tenant_id`, `id`) ON DELETE CASCADE ON UPDATE RESTRICT;
