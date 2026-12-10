ALTER TABLE event_briefs
  ADD COLUMN event_type varchar(80) CHECK (length(btrim(event_type)) > 0),
  ADD COLUMN event_time varchar(5) CHECK (event_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
