import * as grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";
import type { Config } from "../config.js";
import { CircuitBreaker } from "../resilience/circuit-breaker.js";

export interface RoomRef {
  hotelId: string;
  roomTypeId: string;
}

export interface AvailabilityResult {
  hotelId: string;
  roomTypeId: string;
  available: boolean;
  minAvailableRooms: number;
}

export interface SearchPriceResult {
  hotelId: string;
  roomTypeId: string;
  available: boolean;
  currency: string;
  totalMinor: number;
  avgNightlyMinor: number;
}

const LOADER_OPTS: protoLoader.Options = {
  keepCase: true,
  longs: String,
  enums: Number,
  defaults: true,
  oneofs: true,
};

export class SearchGrpcClients {
  private readonly availClient: grpc.Client;
  private readonly pricingClient: grpc.Client;
  readonly availBreaker: CircuitBreaker;
  readonly pricingBreaker: CircuitBreaker;

  constructor(private readonly config: Config) {
    const availPkg = grpc.loadPackageDefinition(
      protoLoader.loadSync(config.AVAILABILITY_PROTO_PATH, LOADER_OPTS),
    ) as unknown as {
      staywise: { availability: { v1: { AvailabilityService: grpc.ServiceClientConstructor } } };
    };
    this.availClient = new availPkg.staywise.availability.v1.AvailabilityService(
      config.AVAILABILITY_GRPC_ADDR,
      grpc.credentials.createInsecure(),
    );

    const pricingPkg = grpc.loadPackageDefinition(
      protoLoader.loadSync(config.PRICING_PROTO_PATH, LOADER_OPTS),
    ) as unknown as {
      staywise: { pricing: { v1: { PricingService: grpc.ServiceClientConstructor } } };
    };
    this.pricingClient = new pricingPkg.staywise.pricing.v1.PricingService(
      config.PRICING_GRPC_ADDR,
      grpc.credentials.createInsecure(),
    );

    this.availBreaker = new CircuitBreaker(
      "availability-service",
      config.BREAKER_FAILURE_THRESHOLD,
      config.BREAKER_RESET_TIMEOUT_MS,
    );
    this.pricingBreaker = new CircuitBreaker(
      "pricing-service",
      config.BREAKER_FAILURE_THRESHOLD,
      config.BREAKER_RESET_TIMEOUT_MS,
    );
  }

  async checkAvailability(
    items: RoomRef[],
    checkIn: string,
    checkOut: string,
    quantity: number,
    correlationId: string,
  ): Promise<Map<string, AvailabilityResult>> {
    if (items.length === 0) return new Map();

    const response = await this.availBreaker.execute(() =>
      this.unaryCall<{
        results: Array<{ hotel_id: string; room_type_id: string; available: boolean; min_available_rooms: number }>;
      }>(
        this.availClient,
        "CheckAvailability",
        {
          items: items.map((i) => ({ hotel_id: i.hotelId, room_type_id: i.roomTypeId })),
          check_in: checkIn,
          check_out: checkOut,
          quantity,
        },
        correlationId,
      ),
    );

    const map = new Map<string, AvailabilityResult>();
    for (const r of response.results ?? []) {
      map.set(`${r.hotel_id}:${r.room_type_id}`, {
        hotelId: r.hotel_id,
        roomTypeId: r.room_type_id,
        available: r.available,
        minAvailableRooms: r.min_available_rooms,
      });
    }
    return map;
  }

  async getQuotesForSearch(
    items: RoomRef[],
    checkIn: string,
    checkOut: string,
    rooms: number,
    correlationId: string,
  ): Promise<Map<string, SearchPriceResult>> {
    if (items.length === 0) return new Map();

    const response = await this.pricingBreaker.execute(() =>
      this.unaryCall<{
        results: Array<{
          hotel_id: string;
          room_type_id: string;
          available: boolean;
          currency: string;
          total_minor: string;
          avg_nightly_minor: string;
        }>;
      }>(
        this.pricingClient,
        "GetQuotesForSearch",
        {
          items: items.map((i) => ({ hotel_id: i.hotelId, room_type_id: i.roomTypeId })),
          check_in: checkIn,
          check_out: checkOut,
          rooms,
        },
        correlationId,
      ),
    );

    const map = new Map<string, SearchPriceResult>();
    for (const r of response.results ?? []) {
      map.set(`${r.hotel_id}:${r.room_type_id}`, {
        hotelId: r.hotel_id,
        roomTypeId: r.room_type_id,
        available: r.available,
        currency: r.currency,
        totalMinor: Number(r.total_minor),
        avgNightlyMinor: Number(r.avg_nightly_minor),
      });
    }
    return map;
  }

  close(): void {
    this.availClient.close();
    this.pricingClient.close();
  }

  private unaryCall<Res>(
    client: grpc.Client,
    method: string,
    payload: unknown,
    correlationId: string,
  ): Promise<Res> {
    const metadata = new grpc.Metadata();
    metadata.set("x-internal-token", this.config.INTERNAL_SERVICE_TOKEN);
    metadata.set("x-correlation-id", correlationId);
    const deadline = new Date(Date.now() + this.config.GRPC_DEADLINE_MS);

    return new Promise<Res>((resolve, reject) => {
      const fn = (
        client as unknown as Record<
          string,
          (req: unknown, md: grpc.Metadata, opts: grpc.CallOptions, cb: (err: grpc.ServiceError | null, res: Res) => void) => void
        >
      )[method];
      fn.call(client, payload, metadata, { deadline }, (err, res) => {
        if (err) return reject(err);
        resolve(res);
      });
    });
  }
}
