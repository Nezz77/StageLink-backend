ALTER TABLE event_briefs
  ADD COLUMN match_latitude numeric(9, 6),
  ADD COLUMN match_longitude numeric(9, 6),
  ADD COLUMN match_radius_km smallint,
  ADD CONSTRAINT event_briefs_matching_radius_check CHECK (
    (match_latitude IS NULL AND match_longitude IS NULL AND match_radius_km IS NULL)
    OR (
      match_latitude IS NOT NULL AND match_longitude IS NOT NULL AND match_radius_km IS NOT NULL
      AND match_latitude BETWEEN -90 AND 90
      AND match_longitude BETWEEN -180 AND 180
      AND match_radius_km BETWEEN 1 AND 500
    )
  );
