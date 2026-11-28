-- CreateIndex
CREATE INDEX `orders_tenant_id_created_at_idx` ON `orders`(`tenant_id`, `created_at`);

-- CreateIndex
CREATE INDEX `payments_tenant_id_captured_at_idx` ON `payments`(`tenant_id`, `captured_at`);

-- CreateIndex
CREATE INDEX `refunds_tenant_id_status_processed_at_idx` ON `refunds`(`tenant_id`, `status`, `processed_at`);

-- CreateIndex
CREATE INDEX `sessions_tenant_id_status_ended_at_idx` ON `sessions`(`tenant_id`, `status`, `ended_at`);

-- CreateIndex
CREATE INDEX `staff_shifts_tenant_id_status_closed_at_idx` ON `staff_shifts`(`tenant_id`, `status`, `closed_at`);

-- CreateIndex
CREATE INDEX `tenant_subscriptions_status_grace_ends_at_idx` ON `tenant_subscriptions`(`status`, `grace_ends_at`);

-- CreateIndex
CREATE INDEX `tenant_subscriptions_status_current_period_end_idx` ON `tenant_subscriptions`(`status`, `current_period_end`);

-- CreateIndex
CREATE INDEX `user_memberships_tenant_id_status_ends_at_idx` ON `user_memberships`(`tenant_id`, `status`, `ends_at`);
