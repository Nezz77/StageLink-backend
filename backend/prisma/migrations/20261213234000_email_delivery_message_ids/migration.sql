ALTER TABLE booking_reminders
  ADD COLUMN smtp_message_id varchar(400),
  ADD CONSTRAINT booking_reminders_smtp_message_id_accepted
    CHECK (smtp_message_id IS NULL OR status = 'accepted');

ALTER TABLE promotional_campaign_recipients
  ADD COLUMN smtp_message_id varchar(400),
  ADD CONSTRAINT promotional_campaign_recipients_smtp_message_id_accepted
    CHECK (smtp_message_id IS NULL OR delivery_status = 'accepted');
