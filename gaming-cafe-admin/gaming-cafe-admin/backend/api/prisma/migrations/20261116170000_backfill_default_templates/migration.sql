-- Backfill: cafes created before a phase did not receive that phase's default WhatsApp templates
-- (provisioning only inserts them for new cafes). Inserts every missing default for every cafe; existing rows,
-- including ones the cafe edited, are left alone (UNIQUE tenant_id, key, channel, locale + INSERT IGNORE).
INSERT IGNORE INTO notification_templates (id, tenant_id, `key`, channel, locale, category, provider_template_name, body, variables, is_active, created_at, updated_at)
SELECT CONCAT('tpl', SUBSTRING(MD5(CONCAT(t.id, ':', d.k)), 1, 24)), t.id, d.k, 'WHATSAPP', 'en', d.c, d.k, d.b, d.v, 1, NOW(3), NOW(3)
FROM tenants t
CROSS JOIN (
  SELECT 'otp' AS k, 'AUTHENTICATION' AS c, '{{1}} is your verification code. For your security, do not share this code.' AS b, '["otp"]' AS v
  UNION ALL SELECT 'booking_confirmed' AS k, 'UTILITY' AS c, 'Booking {{1}} confirmed for {{2}} at {{3}}.' AS b, '["bookingNumber","station","startTime"]' AS v
  UNION ALL SELECT 'booking_reminder' AS k, 'UTILITY' AS c, 'Reminder: your session {{1}} starts at {{2}}.' AS b, '["bookingNumber","startTime"]' AS v
  UNION ALL SELECT 'booking_cancelled' AS k, 'UTILITY' AS c, 'Booking {{1}} has been cancelled.' AS b, '["bookingNumber"]' AS v
  UNION ALL SELECT 'payment_received' AS k, 'UTILITY' AS c, 'Payment of {{1}} received for {{2}}.' AS b, '["amount","reference"]' AS v
  UNION ALL SELECT 'refund_processed' AS k, 'UTILITY' AS c, 'Refund of {{1}} for {{2}} has been initiated. It reaches your {{3}} in 5–7 working days.' AS b, '["amount","reference","destination"]' AS v
  UNION ALL SELECT 'booking_payment_late' AS k, 'UTILITY' AS c, 'Your payment of {{1}} arrived after the hold on {{2}} expired and the slot was taken. A full refund has been initiated.' AS b, '["amount","bookingNumber"]' AS v
  UNION ALL SELECT 'session_ending' AS k, 'UTILITY' AS c, 'Your session on {{1}} ends at {{2}}. Want more time? Ask at the counter or extend from your booking page.' AS b, '["station","endTime"]' AS v
  UNION ALL SELECT 'invoice_issued' AS k, 'UTILITY' AS c, 'Thanks for visiting! Invoice {{1}} for {{2}}: {{3}}' AS b, '["invoiceNumber","amount","link"]' AS v
  UNION ALL SELECT 'payment_link' AS k, 'UTILITY' AS c, 'Balance of {{1}} for booking {{2}}. Pay securely here: {{3}}' AS b, '["amount","bookingNumber","link"]' AS v
  UNION ALL SELECT 'membership_expiry' AS k, 'UTILITY' AS c, 'Your {{1}} membership ends on {{2}}. {{3}} included hours are still left. Renew from your account to keep your benefits.' AS b, '["plan","endDate","hoursLeft"]' AS v
  UNION ALL SELECT 'tournament_registration' AS k, 'UTILITY' AS c, 'You are registered for {{1}} on {{2}}. See you there!' AS b, '["tournament","startTime"]' AS v
  UNION ALL SELECT 'tournament_slot_open' AS k, 'UTILITY' AS c, 'A slot just opened in {{1}}. Register again from My tournaments to take it.' AS b, '["tournament"]' AS v
  UNION ALL SELECT 'referral_reward' AS k, 'UTILITY' AS c, 'You earned {{1}} points: {{2}} played their first session with your referral. Thank you!' AS b, '["points","friend"]' AS v
  UNION ALL SELECT 'waitlist_available' AS k, 'UTILITY' AS c, '{{1}} is free on {{2}}, the time you were waiting for. Book it here before someone else does: {{3}}' AS b, '["station","time","link"]' AS v
  UNION ALL SELECT 'order_ready' AS k, 'UTILITY' AS c, 'Your order {{1}} is ready{{2}}.' AS b, '["orderNumber","where"]' AS v
  UNION ALL SELECT 'birthday_offer' AS k, 'MARKETING' AS c, 'Happy birthday, {{1}}! Enjoy {{2}}% off your next session with code {{3}} (valid till {{4}}).' AS b, '["name","percent","code","validTill"]' AS v
) d;
