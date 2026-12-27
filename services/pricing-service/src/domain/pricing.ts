const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export class PricingError extends Error {
  constructor(
    public readonly code: "INVALID_ARGUMENT" | "NOT_FOUND",
    message: string,
  ) {
    super(message);
    this.name = "PricingError";
  }
}

export interface RatePlan {
  hotelId: string;
  roomTypeId: string;
  currency: string;
  baseNightlyMinor: number;
  taxBps: number;
  serviceFeeMinor: number;
  discountBps: number;
  cancellationFreeHours: number;
}

export interface SeasonalRate {
  startDate: string;
  endDate: string;
  nightlyMinor: number;
}

export interface NightlyPriceBreakdown {
  stayDate: string;
  amountMinor: number;
  seasonalOverride: boolean;
}

export interface CalculatedQuote {
  currency: string;
  nightlyPrices: NightlyPriceBreakdown[];
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  feeMinor: number;
  totalMinor: number;
}

export function expandStayNights(checkIn: string, checkOut: string): string[] {
  if (!DATE_REGEX.test(checkIn) || !DATE_REGEX.test(checkOut)) {
    throw new PricingError("INVALID_ARGUMENT", "Dates must use YYYY-MM-DD format.");
  }
  const start = new Date(`${checkIn}T00:00:00Z`);
  const end = new Date(`${checkOut}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
    throw new PricingError("INVALID_ARGUMENT", "checkOut must be after checkIn.");
  }
  const nights: string[] = [];
  const cursor = new Date(start);
  while (cursor < end) {
    nights.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  if (nights.length > 365) {
    throw new PricingError("INVALID_ARGUMENT", "Stay length cannot exceed 365 nights.");
  }
  return nights;
}

// Half-up integer rounding in basis points (10000 bps = 100%) to avoid floating-point money math.
export function applyBps(amountMinor: number, bps: number): number {
  return Math.floor((amountMinor * bps + 5000) / 10000);
}

export function calculateQuote(
  plan: RatePlan,
  seasonalRates: SeasonalRate[],
  checkIn: string,
  checkOut: string,
  rooms: number,
): CalculatedQuote {
  if (rooms < 1) {
    throw new PricingError("INVALID_ARGUMENT", "rooms must be >= 1.");
  }
  const nights = expandStayNights(checkIn, checkOut);
  const nightlyPrices: NightlyPriceBreakdown[] = [];
  let perRoomSubtotal = 0;

  for (const night of nights) {
    const seasonal = seasonalRates.find((r) => night >= r.startDate && night < r.endDate);
    const amountMinor = seasonal ? seasonal.nightlyMinor : plan.baseNightlyMinor;
    nightlyPrices.push({
      stayDate: night,
      amountMinor,
      seasonalOverride: Boolean(seasonal),
    });
    perRoomSubtotal += amountMinor;
  }

  const subtotalMinor = perRoomSubtotal * rooms;
  const discountMinor = applyBps(subtotalMinor, plan.discountBps);
  const taxableMinor = subtotalMinor - discountMinor;
  const taxMinor = applyBps(taxableMinor, plan.taxBps);
  const feeMinor = plan.serviceFeeMinor * rooms;
  const totalMinor = taxableMinor + taxMinor + feeMinor;

  return {
    currency: plan.currency.trim(),
    nightlyPrices,
    subtotalMinor,
    discountMinor,
    taxMinor,
    feeMinor,
    totalMinor,
  };
}

export function calculateCancellation(params: {
  checkIn: string;
  totalMinor: number;
  currency: string;
  cancellationFreeHours: number;
  cancelAtIso?: string;
}): {
  refundableMinor: number;
  penaltyMinor: number;
  currency: string;
  freeCancellation: boolean;
  reason: string;
} {
  if (!DATE_REGEX.test(params.checkIn)) {
    throw new PricingError("INVALID_ARGUMENT", "checkIn must use YYYY-MM-DD format.");
  }
  if (params.totalMinor < 0) {
    throw new PricingError("INVALID_ARGUMENT", "totalMinor must be >= 0.");
  }
  const checkInTs = new Date(`${params.checkIn}T00:00:00Z`).getTime();
  const cutoffTs = checkInTs - params.cancellationFreeHours * 3600 * 1000;
  const cancelTs = params.cancelAtIso ? new Date(params.cancelAtIso).getTime() : Date.now();
  if (Number.isNaN(cancelTs)) {
    throw new PricingError("INVALID_ARGUMENT", "cancelAt must be a valid ISO timestamp.");
  }

  if (cancelTs <= cutoffTs) {
    return {
      refundableMinor: params.totalMinor,
      penaltyMinor: 0,
      currency: params.currency,
      freeCancellation: true,
      reason: `Cancelled at least ${params.cancellationFreeHours}h before check-in; full refund applies.`,
    };
  }
  return {
    refundableMinor: 0,
    penaltyMinor: params.totalMinor,
    currency: params.currency,
    freeCancellation: false,
    reason: `Cancelled within ${params.cancellationFreeHours}h of check-in; non-refundable window.`,
  };
}
