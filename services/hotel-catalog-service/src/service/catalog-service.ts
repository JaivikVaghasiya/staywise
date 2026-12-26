import { randomUUID } from "node:crypto";
import {
  AppError,
  assertCanPublish,
  canManageHotel,
  type BookingSnapshot,
  type Hotel,
  type Principal,
  type PropertyType,
  type RoomType,
  type RoomTypeStatus,
} from "../domain/catalog.js";
import type { CatalogRepository } from "../repository/catalog-repository.js";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, code: string, field: string): void {
  if (!UUID_REGEX.test(value)) {
    throw new AppError(400, code, `${field} must be a valid UUID.`);
  }
}

export class CatalogService {
  constructor(private readonly repo: CatalogRepository) {}

  async createHotel(
    principal: Principal,
    input: {
      name: string;
      description?: string;
      propertyType: PropertyType;
      city: string;
      state?: string;
      country: string;
      addressLine: string;
      postalCode?: string;
      starRating: number;
      amenities?: string[];
      imageUrls?: string[];
      cancellationFreeHours?: number;
    },
  ): Promise<Hotel> {
    if (principal.role !== "HOTEL_MANAGER" && principal.role !== "ADMIN") {
      throw new AppError(403, "FORBIDDEN", "Only hotel managers or admins can create hotels.");
    }
    return this.repo.createHotel({
      id: randomUUID(),
      name: input.name.trim(),
      description: (input.description ?? "").trim(),
      propertyType: input.propertyType,
      city: input.city.trim(),
      state: (input.state ?? "").trim(),
      country: input.country.trim(),
      addressLine: input.addressLine.trim(),
      postalCode: (input.postalCode ?? "").trim(),
      starRating: input.starRating,
      amenities: input.amenities ?? [],
      imageUrls: input.imageUrls ?? [],
      cancellationFreeHours: input.cancellationFreeHours ?? 24,
      managerId: principal.userId,
    });
  }

  async getHotel(principal: Principal | null, hotelId: string): Promise<Hotel> {
    assertUuid(hotelId, "INVALID_HOTEL_ID", "hotelId");
    const hotel = await this.repo.getHotel(hotelId);
    if (hotel.status !== "PUBLISHED" && (!principal || !canManageHotel(principal, hotel.managerId))) {
      throw new AppError(404, "HOTEL_NOT_FOUND", "Hotel not found.");
    }
    return hotel;
  }

  async updateHotel(
    principal: Principal,
    hotelId: string,
    patch: {
      name?: string;
      description?: string;
      propertyType?: PropertyType;
      city?: string;
      state?: string;
      country?: string;
      addressLine?: string;
      postalCode?: string;
      starRating?: number;
      amenities?: string[];
      imageUrls?: string[];
      cancellationFreeHours?: number;
    },
    correlationId: string,
  ): Promise<Hotel> {
    assertUuid(hotelId, "INVALID_HOTEL_ID", "hotelId");
    const hotel = await this.repo.getHotel(hotelId);
    if (!canManageHotel(principal, hotel.managerId)) {
      throw new AppError(403, "FORBIDDEN", "You do not manage this hotel.");
    }
    return this.repo.updateHotel(
      {
        ...hotel,
        name: patch.name !== undefined ? patch.name.trim() : hotel.name,
        description: patch.description !== undefined ? patch.description.trim() : hotel.description,
        propertyType: patch.propertyType ?? hotel.propertyType,
        city: patch.city !== undefined ? patch.city.trim() : hotel.city,
        state: patch.state !== undefined ? patch.state.trim() : hotel.state,
        country: patch.country !== undefined ? patch.country.trim() : hotel.country,
        addressLine: patch.addressLine !== undefined ? patch.addressLine.trim() : hotel.addressLine,
        postalCode: patch.postalCode !== undefined ? patch.postalCode.trim() : hotel.postalCode,
        starRating: patch.starRating ?? hotel.starRating,
        amenities: patch.amenities ?? hotel.amenities,
        imageUrls: patch.imageUrls ?? hotel.imageUrls,
        cancellationFreeHours: patch.cancellationFreeHours ?? hotel.cancellationFreeHours,
      },
      correlationId,
    );
  }

  async publishHotel(principal: Principal, hotelId: string, correlationId: string): Promise<Hotel> {
    assertUuid(hotelId, "INVALID_HOTEL_ID", "hotelId");
    const hotel = await this.repo.getHotel(hotelId);
    if (!canManageHotel(principal, hotel.managerId)) {
      throw new AppError(403, "FORBIDDEN", "You do not manage this hotel.");
    }
    const activeCount = await this.repo.countActiveRoomTypes(hotelId);
    assertCanPublish(hotel, activeCount);
    return this.repo.publishHotel(hotelId, correlationId);
  }

  async createRoomType(
    principal: Principal,
    hotelId: string,
    input: {
      name: string;
      description?: string;
      maxAdults: number;
      maxChildren?: number;
      bedType?: string;
      amenities?: string[];
      imageUrls?: string[];
    },
    correlationId: string,
  ): Promise<RoomType> {
    assertUuid(hotelId, "INVALID_HOTEL_ID", "hotelId");
    const hotel = await this.repo.getHotel(hotelId);
    if (!canManageHotel(principal, hotel.managerId)) {
      throw new AppError(403, "FORBIDDEN", "You do not manage this hotel.");
    }
    return this.repo.createRoomType(
      {
        id: randomUUID(),
        hotelId,
        name: input.name.trim(),
        description: (input.description ?? "").trim(),
        maxAdults: input.maxAdults,
        maxChildren: input.maxChildren ?? 0,
        bedType: (input.bedType ?? "").trim(),
        amenities: input.amenities ?? [],
        imageUrls: input.imageUrls ?? [],
        status: "ACTIVE",
      },
      correlationId,
    );
  }

  async updateRoomType(
    principal: Principal,
    hotelId: string,
    roomTypeId: string,
    patch: {
      name?: string;
      description?: string;
      maxAdults?: number;
      maxChildren?: number;
      bedType?: string;
      amenities?: string[];
      imageUrls?: string[];
      status?: RoomTypeStatus;
    },
    correlationId: string,
  ): Promise<RoomType> {
    assertUuid(hotelId, "INVALID_HOTEL_ID", "hotelId");
    assertUuid(roomTypeId, "INVALID_ROOM_TYPE_ID", "roomTypeId");
    const hotel = await this.repo.getHotel(hotelId);
    if (!canManageHotel(principal, hotel.managerId)) {
      throw new AppError(403, "FORBIDDEN", "You do not manage this hotel.");
    }
    const existing = await this.repo.getRoomType(hotelId, roomTypeId);
    return this.repo.updateRoomType(
      {
        ...existing,
        name: patch.name !== undefined ? patch.name.trim() : existing.name,
        description: patch.description !== undefined ? patch.description.trim() : existing.description,
        maxAdults: patch.maxAdults ?? existing.maxAdults,
        maxChildren: patch.maxChildren ?? existing.maxChildren,
        bedType: patch.bedType !== undefined ? patch.bedType.trim() : existing.bedType,
        amenities: patch.amenities ?? existing.amenities,
        imageUrls: patch.imageUrls ?? existing.imageUrls,
        status: patch.status ?? existing.status,
      },
      correlationId,
    );
  }

  async getBookingSnapshot(hotelId: string, roomTypeId: string): Promise<BookingSnapshot> {
    assertUuid(hotelId, "INVALID_HOTEL_ID", "hotelId");
    assertUuid(roomTypeId, "INVALID_ROOM_TYPE_ID", "roomTypeId");
    return this.repo.getBookingSnapshot(hotelId, roomTypeId);
  }
}
