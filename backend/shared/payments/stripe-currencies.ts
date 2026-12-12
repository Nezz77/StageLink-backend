import { z } from 'zod';

const foreignCurrencies = ['SGD', 'USD'] as const;
export const stripeCurrency = z.enum(['LKR', ...foreignCurrencies]);
export const stripeProviderCurrency = z.enum(['lkr', 'sgd', 'usd']);
export const stripeCurrencyOption = z.object({
  currency: stripeCurrency,
  amountMinor: z.number().int().min(1).max(2_147_483_647),
});

const rate = z.number().min(0.000000001).max(1);
const ratesResponse = z.object({
  result: z.literal('success'),
  base_code: z.literal('LKR'),
  time_last_update_unix: z.number().int().min(1).max(8_640_000_000_000),
  time_next_update_unix: z.number().int().min(1).max(8_640_000_000_000),
  rates: z.object({ SGD: rate, USD: rate }),
});
type Rates = { values: z.infer<typeof ratesResponse>['rates']; updatedAt: Date };
const rateUrl = 'https://open.er-api.com/v6/latest/LKR';
const hour = 60 * 60 * 1000;

export function makeStripeCurrencyRates(send = fetch, clock = Date.now) {
  let cached: Rates | null = null;
  let checkAgainAt = 0;
  let pending: Promise<Rates | null> | null = null;

  function usable() {
    return cached && clock() - cached.updatedAt.getTime() <= 36 * hour ? cached : null;
  }

  async function refresh() {
    // A provider outage must leave the LKR checkout available.
    checkAgainAt = clock() + hour;
    try {
      const response = await send(rateUrl, { redirect: 'error', signal: AbortSignal.timeout(3000) });
      if (!response.ok) return usable();
      const data = ratesResponse.parse(await response.json());
      const updatedAt = new Date(data.time_last_update_unix * 1000);
      const nextUpdate = data.time_next_update_unix * 1000;
      const age = clock() - updatedAt.getTime();
      if (age < -60_000 || age > 36 * hour || nextUpdate <= updatedAt.getTime() ||
        (cached && updatedAt < cached.updatedAt)) return usable();
      cached = { values: data.rates, updatedAt };
      checkAgainAt = Math.max(checkAgainAt, Math.min(nextUpdate, clock() + 24 * hour));
    } catch {
      return usable();
    }
    return usable();
  }

  return async () => {
    if (pending) return pending;
    if (checkAgainAt > clock()) return usable();
    pending = refresh().finally(() => { pending = null; });
    return pending;
  };
}

function roundedRatio(value: number, multiplier: number, divisor: number) {
  return Number((BigInt(value) * BigInt(multiplier) + BigInt(divisor) / 2n) / BigInt(divisor));
}

export function stripeCurrencyOptions(amountMinor: number, rates: Rates | null) {
  const options: z.infer<typeof stripeCurrencyOption>[] = [{ currency: 'LKR', amountMinor }];
  if (rates) {
    for (const currency of foreignCurrencies) {
      const converted = roundedRatio(amountMinor, Math.round(rates.values[currency] * 1_000_000_000), 1_000_000_000);
      if (converted >= 100) options.push({ currency, amountMinor: converted });
    }
  }
  return { options, rateUpdatedAt: options.length > 1 ? rates!.updatedAt.toISOString() : null };
}

export function stripeRefundShare(amountMinor: number, chargedMinor: number, previouslyRefunded: number, refundMinor: number) {
  if (amountMinor <= 0 || chargedMinor <= 0 || previouslyRefunded < 0 || refundMinor <= 0 ||
    previouslyRefunded + refundMinor > amountMinor) return 0;
  return roundedRatio(previouslyRefunded + refundMinor, chargedMinor, amountMinor) -
    roundedRatio(previouslyRefunded, chargedMinor, amountMinor);
}
