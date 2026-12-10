import { Prisma } from '../../../generated/prisma/client.js';

export function colomboEventWindow(date: string, eventTime: string | null = null) {
  const start = Prisma.sql`((${date}::date + COALESCE(${eventTime}::time, time '00:00')) AT TIME ZONE 'Asia/Colombo')`;
  const end = eventTime === null
    ? Prisma.sql`((${date}::date + 1)::timestamp AT TIME ZONE 'Asia/Colombo')`
    : Prisma.sql`${start} + interval '1 millisecond'`;
  return Prisma.sql`event_window AS MATERIALIZED (
    SELECT tstzrange(${start}, ${end}, '[)') AS span, clock_timestamp() AS observed_at
  ), calendar_zones AS MATERIALIZED (
    SELECT DISTINCT lower(name) AS name FROM pg_timezone_names
  )`;
}

// Both recommendation queries use l.owner_id and the event_window CTE.
export function recommendationCalendar(includeArtistBookings = false) {
  const bookings = includeArtistBookings ? Prisma.sql`
        UNION ALL
        SELECT booking.starts_at, booking.ends_at
        FROM booking_reservation_lines line
        JOIN bookings booking ON booking.id = line.booking_id
        WHERE line.resource = 'artist' AND line.resource_id = l.owner_id
          AND booking.starts_at < upper(event_window.span) AND booking.ends_at > lower(event_window.span)
          -- Mirror the active allocation rule in reservationStock.
          AND booking.cancelled_at IS NULL AND (
            booking.agreed_at IS NOT NULL OR (
              (booking.provider_decision IS NULL OR booking.provider_decision = 'accepted')
              AND booking.hold_expires_at > event_window.observed_at
            )
          )
  ` : Prisma.empty;
  return Prisma.sql`
    LEFT JOIN availability_calendars calendar ON calendar.owner_id = l.owner_id
    LEFT JOIN calendar_zones zone ON zone.name = lower(calendar.timezone)
    LEFT JOIN LATERAL (
      SELECT COALESCE(range_agg(tstzrange(busy.starts_at, busy.ends_at, '[)')), '{}'::tstzmultirange) AS span
      FROM (
        SELECT block.starts_at, block.ends_at
        FROM availability_blocks block
        WHERE block.owner_id = l.owner_id
          AND block.starts_at < upper(event_window.span) AND block.ends_at > lower(event_window.span)
        ${bookings}
      ) busy
    ) unavailable ON true
  `;
}

export const hasOpenRecommendationInterval = Prisma.sql`
      -- A date-only brief can overlap more than one day in the provider's calendar.
      CASE WHEN zone.name IS NOT NULL AND jsonb_array_length(calendar.hours) = 7 THEN EXISTS (
        SELECT 1
        FROM LATERAL (
          SELECT (lower(event_window.span) AT TIME ZONE zone.name)::date AS first_day,
                 ((upper(event_window.span) - interval '1 millisecond') AT TIME ZONE zone.name)::date AS last_day
        ) local_days
        CROSS JOIN LATERAL generate_series(0, local_days.last_day - local_days.first_day) AS days(day_offset)
        CROSS JOIN LATERAL jsonb_to_recordset(calendar.hours) AS hours(day integer, opens time, closes time)
        CROSS JOIN LATERAL (
          SELECT ((local_days.first_day + days.day_offset) + hours.opens) AT TIME ZONE zone.name AS opens_at,
                 ((local_days.first_day + days.day_offset) + hours.closes) AT TIME ZONE zone.name AS closes_at
        ) schedule
        WHERE hours.day = extract(dow FROM local_days.first_day + days.day_offset)
          AND hours.opens IS NOT NULL AND hours.closes IS NOT NULL
          AND NOT isempty(
            (tstzmultirange(tstzrange(schedule.opens_at, greatest(schedule.opens_at, schedule.closes_at), '[)'))
              * tstzmultirange(event_window.span)) - unavailable.span
          )
      ) ELSE NOT (unavailable.span @> event_window.span) END
`;
