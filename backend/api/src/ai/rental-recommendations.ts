import { z } from 'zod';
import { Prisma, type EventBrief, type MatchingVersion } from '../../../generated/prisma/client.js';
import { databaseNow } from '../../../shared/database-clock.js';
import { PublicError } from '../auth/errors.js';
import { reservationStock } from '../bookings/reservations.js';
import { bookingSelection } from '../bookings/selection.js';
import { publicRentalFilter } from '../catalog/rentals.js';
import { providerWithinRadius } from '../catalog/search.js';
import { briefRequirements } from '../events/briefs.js';
import { colomboEventWindow, hasOpenRecommendationInterval, recommendationCalendar } from './recommendation-calendar.js';

const rentalResult = z.object({
  listingId: z.string().uuid(),
  version: z.number().int().positive().max(2_147_483_647),
  kind: z.enum(['equipment', 'bundle']),
  title: z.string(),
  score: z.number().min(0).max(100),
  priceMinor: z.number().int().positive().describe('Estimated one-day rental subtotal in LKR minor units for the suggested quantity. Excludes security deposits.'),
  quantity: z.number().int().positive(),
  matchedRequirements: z.number().int().min(1).max(25),
  city: z.string(),
  rating: z.number().min(1).max(5).nullable(),
  reviewCount: z.number().int().nonnegative(),
});
type RentalResult = z.infer<typeof rentalResult>;

const rentalResults = z.array(rentalResult).max(3);
export const rentalRecommendationItems = z.array(rentalResult.extend({ currentVersion: z.boolean() })).max(3);

export async function presentRentalRecommendations(tx: Prisma.TransactionClient, value: unknown) {
  const snapshot = rentalResults.parse(value);
  if (!snapshot.length) return [];
  const current = await tx.rentalListing.findMany({
    where: { ...publicRentalFilter, id: { in: snapshot.map(item => item.listingId) } },
    select: { id: true, publishedVersion: true },
  });
  const versions = new Map(current.map(listing => [listing.id, listing.publishedVersion]));
  return snapshot.map(item => ({ ...item, currentVersion: versions.get(item.listingId) === item.version }));
}

const dayMs = 86_400_000;

function equipmentKeywords(text: Prisma.Sql) {
  return Prisma.sql`regexp_replace(
    regexp_replace(
      regexp_replace(lower(${text}), '\\m(lapels?|laval(iere|ier)s?)\\M', 'lavalier', 'g'),
      '\\m(mics?|microphones?)\\M', 'microphone', 'g'
    ),
    '\\m(mixing consoles?|mixers?)\\M', 'mixer', 'g'
  )`;
}

export async function rankRentals(tx: Prisma.TransactionClient, brief: EventBrief, weights: MatchingVersion) {
  const needs = briefRequirements.parse(brief.requirements).filter(requirement => requirement.category === 'equipment');
  if (!needs.length) return [];
  const city = brief.city.trim().toLowerCase();
  const locationMatches = brief.matchLatitude !== null && brief.matchLongitude !== null && brief.matchRadiusKm !== null
    ? providerWithinRadius(brief.matchLatitude.toNumber(), brief.matchLongitude.toNumber(), brief.matchRadiusKm)
    : Prisma.sql`lower(trim(p.approved_snapshot->>'city')) = ${city}`;

  const date = brief.eventDate.toISOString().slice(0, 10);
  const candidates = await tx.$queryRaw<RentalResult[]>`
    WITH ${colomboEventWindow(date)}, needs AS MATERIALIZED (
      SELECT quantity, plainto_tsquery('english', ${equipmentKeywords(Prisma.sql`description`)}) AS keywords,
             plainto_tsquery('english', ${equipmentKeywords(Prisma.sql`
               regexp_replace(description, '\\s+for\\s+.+$', '', 'i')
             `)}) AS equipment_keywords
      FROM jsonb_to_recordset(${JSON.stringify(needs)}::jsonb) AS need(description text, quantity integer)
    )
    SELECT l.id AS "listingId", l.kind::text, v.title, v.version, p.approved_snapshot->>'city' AS city,
           coverage.quantity, coverage.matched AS "matchedRequirements", subtotal.minor::integer AS "priceMinor",
           reviews.rating, reviews.count AS "reviewCount",
           round((
             ${weights.genre} * coverage.matched::numeric / ${needs.length}::integer +
             ${weights.budget} * (1 - subtotal.minor::numeric / ${brief.budgetMinor}) +
             CASE WHEN ${locationMatches} THEN ${weights.location} ELSE 0 END +
             ${weights.rating} * COALESCE(reviews.rating, 0) / 5
           )::numeric, 2)::double precision AS score
    FROM rental_listings l
    JOIN rental_listing_versions v ON v.listing_id = l.id AND v.version = l.published_version
    JOIN auth_users u ON u.id = l.owner_id
    JOIN provider_profiles p ON p.user_id = l.owner_id AND p.kind = 'renter'
    CROSS JOIN event_window
    ${recommendationCalendar()}
    CROSS JOIN LATERAL (
      WITH components AS (
        SELECT l.id, v.title, v.category, 1 AS units
        WHERE l.kind = 'equipment'
        UNION ALL
        SELECT equipment.id, published.title, published.category, item.quantity
        FROM jsonb_to_recordset(v.bundle_items) AS item("listingId" uuid, quantity integer, version integer)
        JOIN rental_listings equipment ON equipment.id = item."listingId"
          AND equipment.status = 'published' AND equipment.kind = 'equipment' AND equipment.owner_id = l.owner_id
          AND equipment.published_version = item.version
        JOIN rental_listing_versions published ON published.listing_id = equipment.id AND published.version = item.version
        WHERE l.kind = 'bundle'
      ), allocated AS (
        SELECT component.id, count(*)::integer AS matches,
               ceil(sum(needs.quantity)::numeric / component.units)::integer AS quantity
        FROM needs
        CROSS JOIN LATERAL (
          SELECT id, units FROM components
          CROSS JOIN LATERAL (
            SELECT to_tsvector('english', ${equipmentKeywords(Prisma.sql`title || ' ' || category`)}) AS terms
          ) catalog
          WHERE catalog.terms @@ needs.keywords OR catalog.terms @@ needs.equipment_keywords
          ORDER BY (catalog.terms @@ needs.keywords) DESC, units DESC, id ASC LIMIT 1
        ) component
        GROUP BY component.id, component.units
      )
      -- A unit cannot fulfil two separately requested quantities at the same event.
      SELECT max(quantity) AS quantity, sum(matches)::integer AS matched FROM allocated
    ) coverage
    CROSS JOIN LATERAL (SELECT v.daily_rate_minor::bigint * coverage.quantity AS minor) subtotal
    LEFT JOIN LATERAL (
      SELECT avg(rating)::double precision AS rating, count(*)::integer AS count
      FROM booking_reviews
      WHERE target_kind = 'rental' AND target_id = l.id AND status = 'published'
    ) reviews ON true
    WHERE l.status = 'published' AND l.kind IN ('equipment', 'bundle')
      AND v.daily_rate_minor <= ${brief.budgetMinor} AND subtotal.minor <= ${brief.budgetMinor}
      AND u.disabled_at IS NULL AND u.email_verified_at IS NOT NULL AND 'renter'::"AuthRole" = ANY(u.roles)
      AND p.approved_revision IS NOT NULL AND p.approved_snapshot IS NOT NULL
      AND (${hasOpenRecommendationInterval})
    ORDER BY (coverage.matched = ${needs.length}::integer) DESC, score DESC, l.id ASC
  `;
  if (!candidates.length) return [];

  const startsAt = new Date(date + 'T00:00:00+05:30');
  const window = { startsAt, endsAt: new Date(startsAt.getTime() + dayMs) };
  const now = await databaseNow(tx);
  const available = new Map<string, number>();
  const matches: RentalResult[] = [];
  for (const candidate of candidates) {
    let selection;
    try {
      selection = await bookingSelection(tx, {
        targetKind: 'rental', targetId: candidate.listingId, targetVersion: candidate.version,
        quantity: candidate.quantity, rateUnit: 'day', addonIds: [],
      }, dayMs);
    } catch (error) {
      if (error instanceof PublicError && error.code === 'LISTING_VERSION_CHANGED') continue;
      throw error;
    }
    let fits = true;
    for (const line of selection.lines) {
      const key = line.resourceId + ':' + line.capacity;
      let units = available.get(key);
      if (units === undefined) {
        units = (await reservationStock(tx, line, window, now)).availableUnits;
        available.set(key, units);
      }
      if (units < line.quantity) {
        fits = false;
        break;
      }
    }
    if (fits) matches.push(rentalResult.parse(candidate));
    if (matches.length === 3) break;
  }
  return matches;
}
