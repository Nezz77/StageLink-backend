ALTER TABLE artist_gig_versions
  ADD COLUMN photo_item_ids UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  ADD CONSTRAINT artist_gig_versions_photo_limit CHECK (cardinality(photo_item_ids) <= 5);
