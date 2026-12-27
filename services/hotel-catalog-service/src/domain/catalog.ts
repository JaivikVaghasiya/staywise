export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export type Role = "GUEST" | "HOTEL_MANAGER" | "ADMIN";
export type HotelStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED";
export type RoomTypeStatus = "ACTIVE" | "INACTIVE";
export type PropertyType = "HOTEL" | "RESORT" | "APARTMENT" | "HOSTEL" | "VILLA";

export interface Principal {
  userId: string;
  email: string;
  role: Role;
}

export interface RoomType {
  id: string;
  hotelId: string;
  name: string;
  description: string;
  maxAdults: number;
  maxChildren: number;
  bedType: string;
  amenities: string[];
  imageUrls: string[];
  status: RoomTypeStatus;
  createdAt: string;
  updatedAt: string;
}

export interface Hotel {
  id: string;
  name: string;
  description: string;
  propertyType: PropertyType;
  city: string;
  state: string;
  country: string;
  addressLine: string;
  postalCode: string;
  starRating: number;
  amenities: string[];
  imageUrls: string[];
  cancellationFreeHours: number;
  status: HotelStatus;
  managerId: string;
  roomTypes: RoomType[];
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
}

export interface BookingSnapshot {
  hotelId: string;
  hotelName: string;
  city: string;
  country: string;
  addressLine: string;
  hotelStatus: HotelStatus;
  roomTypeId: string;
  roomTypeName: string;
  maxAdults: number;
  maxChildren: number;
  roomTypeStatus: RoomTypeStatus;
  cancellationFreeHours: number;
  managerId: string;
  bookable: boolean;
}

export function canManageHotel(principal: Principal, managerId: string): boolean {
  if (principal.role === "ADMIN") return true;
  return principal.role === "HOTEL_MANAGER" && principal.userId === managerId;
}

export function assertCanPublish(hotel: Hotel, activeRoomCount: number): void {
  if (hotel.status === "ARCHIVED") {
    throw new AppError(409, "HOTEL_ARCHIVED", "Archived hotels cannot be published.");
  }
  if (activeRoomCount < 1) {
    throw new AppError(409, "NO_ACTIVE_ROOM_TYPES", "Hotel must have at least one active room type before publishing.");
  }
}
