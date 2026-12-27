const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export function expandStayNights(checkIn: string, checkOut: string): string[] {
  if (!DATE_REGEX.test(checkIn) || !DATE_REGEX.test(checkOut)) {
    throw new Error("Dates must use YYYY-MM-DD format.");
  }
  const start = new Date(`${checkIn}T00:00:00Z`);
  const end = new Date(`${checkOut}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) {
    throw new Error("checkOut must be after checkIn.");
  }

  const nights: string[] = [];
  const cursor = new Date(start);
  while (cursor < end) {
    nights.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  if (nights.length > 365) {
    throw new Error("Stay length cannot exceed 365 nights.");
  }
  return nights;
}

export function formatPgDate(value: unknown): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  return String(value).slice(0, 10);
}
