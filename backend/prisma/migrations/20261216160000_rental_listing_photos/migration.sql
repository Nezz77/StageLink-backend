ALTER TABLE rental_listing_versions
  ADD COLUMN photo_item_ids UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  ADD CONSTRAINT rental_listing_versions_photo_limit CHECK (cardinality(photo_item_ids) <= 5);
