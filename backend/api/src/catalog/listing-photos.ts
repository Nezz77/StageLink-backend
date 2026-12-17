import { z } from 'zod';
import type { Prisma } from '../../../generated/prisma/client.js';
import { PublicError } from '../auth/errors.js';

type ProviderKind = 'artist' | 'renter';
const uuid = z.string().uuid();
export const photoItemIds = z.array(uuid).max(5).refine(ids => new Set(ids.map(id => id.toLowerCase())).size === ids.length);
export const listingPhotos = z.array(z.object({ itemId: uuid, assetId: uuid, caption: z.string() })).max(5);

function approvedPhotoFilter(kind: ProviderKind) {
  return {
    kind, status: 'approved',
    asset: { status: 'ready', purpose: kind === 'artist' ? 'portfolio' : 'equipment', mime: { in: ['image/jpeg', 'image/png', 'image/webp'] } },
  } satisfies Prisma.PortfolioItemWhereInput;
}

export function approvedPhotos(kind: ProviderKind) {
  return {
    where: approvedPhotoFilter(kind),
    select: { id: true, caption: true, asset: { select: { id: true, ownerId: true } } } as const,
  };
}

export function presentListingPhotos(
  ids: string[], ownerId: string,
  approved: Array<{ id: string; caption: string; asset: { id: string; ownerId: string } | null }>,
) {
  return ids.flatMap(itemId => {
    const item = approved.find(photo => photo.id === itemId);
    return item?.asset?.ownerId === ownerId ? [{ itemId, assetId: item.asset.id, caption: item.caption }] : [];
  });
}

export async function validateListingPhotos(tx: Prisma.TransactionClient, ownerId: string, kind: ProviderKind, ids: string[]) {
  const normalized = ids.map(id => id.toLowerCase());
  if (!normalized.length) return normalized;
  const filter = approvedPhotoFilter(kind);
  const photos = await tx.portfolioItem.findMany({
    where: { ...filter, id: { in: normalized }, ownerId, asset: { ...filter.asset, ownerId } },
    select: { asset: { select: { sha256: true } } },
  });
  if (photos.length !== normalized.length) {
    throw new PublicError(409, kind === 'artist' ? 'GIG_PHOTO_UNAVAILABLE' : 'RENTAL_PHOTO_UNAVAILABLE',
      'Choose photos that are approved in your portfolio.');
  }
  if (new Set(photos.map(photo => photo.asset?.sha256)).size !== photos.length) {
    throw new PublicError(409, 'DUPLICATE_LISTING_PHOTOS', 'Choose different photos for the cover and gallery.');
  }
  return normalized;
}
