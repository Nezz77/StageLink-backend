ALTER TABLE recommendation_runs
  ADD COLUMN rental_results jsonb NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(rental_results) = 'array' AND jsonb_array_length(rental_results) <= 3);
