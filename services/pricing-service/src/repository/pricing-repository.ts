import { randomUUID } from "node:crypto";
import type pg from "pg";
import {
  calculateQuote,
  expandStayNights,
  PricingError,
  type NightlyPriceBreakdown,
  type RatePlan,
  type SeasonalRate,
} from "../domain/pricing.js";

export interface QuoteView {
  quoteId: string;
  hotelId: string;
  roomTypeId: string;
  checkIn: string;
  checkOut: string;
  rooms: number;
  currency: string;
  nightlyPrices: NightlyPriceBreakdown[];
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  feeMinor: number;
  totalMinor: number;
  expiresAt: string;
}

function fmtDate(value: unknown): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

function mapQuoteRow(row: Record<string, unknown>): QuoteView {
  return {
    quoteId: row.id as string,
    hotelId: row.hotel_id as string,
    roomTypeId: row.room_type_id as string,
    checkIn: fmtDate(row.check_in),
    checkOut: fmtDate(row.check_out),
    rooms: row.rooms as number,
    currency: String(row.currency).trim(),
    nightlyPrices: row.nightly_breakdown as NightlyPriceBreakdown[],
    subtotalMinor: Number(row.subtotal_minor),
    discountMinor: Number(row.discount_minor),
    taxMinor: Number(row.tax_minor),
    feeMinor: Number(row.fee_minor),
    totalMinor: Number(row.total_minor),
    expiresAt: (row.expires_at as Date).toISOString(),
  };
}

export class PricingRepository {
  constructor(private readonly pool: pg.Pool) {}

  async ping(): Promise<void> {
    await this.pool.query("SELECT 1");
  }

  async createQuote(params: {
    hotelId: string;
    roomTypeId: string;
    checkIn: string;
    checkOut: string;
    rooms: number;
    ttlSeconds: number;
  }): Promise<QuoteView> {
    const planRes = await this.pool.query(
      "SELECT * FROM rate_plans WHERE hotel_id = $1 AND room_type_id = $2",
      [params.hotelId, params.roomTypeId],
    );
    if (!planRes.rowCount) {
      throw new PricingError("NOT_FOUND", "Rate plan not found for hotel and room type.");
    }
    const p = planRes.rows[0];
    const plan: RatePlan = {
      hotelId: p.hotel_id as string,
      roomTypeId: p.room_type_id as string,
      currency: String(p.currency).trim(),
      baseNightlyMinor: Number(p.base_nightly_minor),
      taxBps: p.tax_bps as number,
      serviceFeeMinor: Number(p.service_fee_minor),
      discountBps: p.discount_bps as number,
      cancellationFreeHours: p.cancellation_free_hours as number,
    };

    const seasonalRes = await this.pool.query(
      `SELECT start_date, end_date, nightly_minor
       FROM seasonal_rates
       WHERE hotel_id = $1 AND room_type_id = $2
         AND end_date > $3::date AND start_date < $4::date
       ORDER BY created_at DESC`,
      [params.hotelId, params.roomTypeId, params.checkIn, params.checkOut],
    );
    const seasonalRates: SeasonalRate[] = seasonalRes.rows.map((r) => ({
      startDate: fmtDate(r.start_date),
      endDate: fmtDate(r.end_date),
      nightlyMinor: Number(r.nightly_minor),
    }));

    const calc = calculateQuote(plan, seasonalRates, params.checkIn, params.checkOut, params.rooms);
    const quoteId = randomUUID();

    const insertRes = await this.pool.query(
      `INSERT INTO quotes (
        id, hotel_id, room_type_id, check_in, check_out, rooms, currency,
        nightly_breakdown, subtotal_minor, discount_minor, tax_minor, fee_minor, total_minor, expires_at
      ) VALUES ($1,$2,$3,$4::date,$5::date,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,NOW() + ($14 || ' seconds')::interval)
      RETURNING *`,
      [
        quoteId, params.hotelId, params.roomTypeId, params.checkIn, params.checkOut, params.rooms,
        calc.currency, JSON.stringify(calc.nightlyPrices),
        calc.subtotalMinor, calc.discountMinor, calc.taxMinor, calc.feeMinor, calc.totalMinor, params.ttlSeconds,
      ],
    );
    return mapQuoteRow(insertRes.rows[0]);
  }

  async getQuoteById(quoteId: string): Promise<QuoteView> {
    const res = await this.pool.query("SELECT * FROM quotes WHERE id = $1", [quoteId]);
    if (!res.rowCount) {
      throw new PricingError("NOT_FOUND", "Quote not found.");
    }
    return mapQuoteRow(res.rows[0]);
  }

  async getQuotesForSearch(
    items: Array<{ hotelId: string; roomTypeId: string }>,
    checkIn: string,
    checkOut: string,
    rooms: number,
  ): Promise<
    Array<{
      hotelId: string;
      roomTypeId: string;
      available: boolean;
      currency: string;
      totalMinor: number;
      avgNightlyMinor: number;
    }>
  > {
    const nights = expandStayNights(checkIn, checkOut);
    if (items.length === 0) return [];

    const hotelIds = items.map((i) => i.hotelId);
    const roomTypeIds = items.map((i) => i.roomTypeId);

    const plansRes = await this.pool.query(
      `SELECT rp.*
       FROM rate_plans rp
       JOIN unnest($1::uuid[], $2::uuid[]) AS t(hotel_id, room_type_id)
         ON rp.hotel_id = t.hotel_id AND rp.room_type_id = t.room_type_id`,
      [hotelIds, roomTypeIds],
    );

    const seasonalRes = await this.pool.query(
      `SELECT sr.*
       FROM seasonal_rates sr
       JOIN unnest($1::uuid[], $2::uuid[]) AS t(hotel_id, room_type_id)
         ON sr.hotel_id = t.hotel_id AND sr.room_type_id = t.room_type_id
       WHERE sr.end_date > $3::date AND sr.start_date < $4::date
       ORDER BY sr.created_at DESC`,
      [hotelIds, roomTypeIds, checkIn, checkOut],
    );

    const planMap = new Map<string, RatePlan>();
    for (const p of plansRes.rows) {
      planMap.set(`${p.hotel_id}:${p.room_type_id}`, {
        hotelId: p.hotel_id as string,
        roomTypeId: p.room_type_id as string,
        currency: String(p.currency).trim(),
        baseNightlyMinor: Number(p.base_nightly_minor),
        taxBps: p.tax_bps as number,
        serviceFeeMinor: Number(p.service_fee_minor),
        discountBps: p.discount_bps as number,
        cancellationFreeHours: p.cancellation_free_hours as number,
      });
    }

    const seasonalMap = new Map<string, SeasonalRate[]>();
    for (const r of seasonalRes.rows) {
      const key = `${r.hotel_id}:${r.room_type_id}`;
      const list = seasonalMap.get(key) ?? [];
      list.push({
        startDate: fmtDate(r.start_date),
        endDate: fmtDate(r.end_date),
        nightlyMinor: Number(r.nightly_minor),
      });
      seasonalMap.set(key, list);
    }

    return items.map((item) => {
      const key = `${item.hotelId}:${item.roomTypeId}`;
      const plan = planMap.get(key);
      if (!plan) {
        return {
          hotelId: item.hotelId,
          roomTypeId: item.roomTypeId,
          available: false,
          currency: "",
          totalMinor: 0,
          avgNightlyMinor: 0,
        };
      }
      const calc = calculateQuote(plan, seasonalMap.get(key) ?? [], checkIn, checkOut, rooms);
      return {
        hotelId: item.hotelId,
        roomTypeId: item.roomTypeId,
        available: true,
        currency: calc.currency,
        totalMinor: calc.totalMinor,
        avgNightlyMinor: Math.floor((calc.subtotalMinor + Math.floor((nights.length * rooms) / 2)) / (nights.length * rooms)),
      };
    });
  }
}
