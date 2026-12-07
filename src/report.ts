import type { Pricing } from './config';
import type { Store } from './store';

export type Period = 'today' | 'week' | 'month' | 'year';

export const PERIODS: readonly Period[] = ['today', 'week', 'month', 'year'];

const MINUTES_PER_DAY = 24 * 60;

/** Start of the period in the server's local time zone. */
export function periodStart(period: Period, now: Date): Date {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  switch (period) {
    case 'today':
      return new Date(y, m, d);
    case 'week': {
      const daysSinceMonday = (now.getDay() + 6) % 7; // Monday = 0 ... Sunday = 6
      return new Date(y, m, d - daysSinceMonday);
    }
    case 'month':
      return new Date(y, m, 1);
    case 'year':
      return new Date(y, 0, 1);
  }
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

export function buildReport(store: Store, pricing: Pricing, period: Period, now = new Date()) {
  const from = periodStart(period, now);
  const elapsedMinutes = (now.getTime() - from.getTime()) / 60_000;
  const { heatingMinutes, hotWaterMinutes } = store.usage(from.getTime(), now.getTime());

  // metered charge = (heating minutes + hot water minutes) x boiler rate x gas price
  const gasM3 = (heatingMinutes + hotWaterMinutes) * pricing.boilerM3PerMin;
  const meteredCharge = gasM3 * pricing.gasPencePerM3;

  // standing charge = elapsed minutes x (pence per day / minutes per day)
  const standingCharge = elapsedMinutes * (pricing.standingPencePerDay / MINUTES_PER_DAY);

  const net_total_pence = meteredCharge + standingCharge;
  const vat_pence = net_total_pence * pricing.vatRate;

  return {
    period,
    from: from.toISOString(),
    to: now.toISOString(),
    heating_minutes: heatingMinutes,
    hot_water_minutes: hotWaterMinutes,
    elapsed_minutes: round2(elapsedMinutes),
    gas_m3: Math.round(gasM3 * 1000) / 1000,
    metered_charge_pence: round2(meteredCharge),
    standing_charge_pence: round2(standingCharge),
    net_total_pence: round2(net_total_pence),
    vat_pence: round2(vat_pence),
    grand_total_pence: round2(net_total_pence + vat_pence),
  };
}
