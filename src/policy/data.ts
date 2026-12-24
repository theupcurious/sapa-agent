import flightsJson from "../../data/flights.json";
import bookingsJson from "../../data/bookings.json";
import type { Airport, AlternativeFlight, Booking, Flight } from "./types";

export const DEMO_NOW: string = flightsJson.demo_now;
export const AIRPORTS = flightsJson.airports as Record<string, Airport>;
export const FLIGHTS = flightsJson.flights as Flight[];
export const ALTERNATIVES = flightsJson.alternatives as AlternativeFlight[];
export const BOOKINGS = bookingsJson.bookings as Booking[];

export function normalizeFlightNo(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

export function normalizeRef(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

export function findBooking(ref: string): Booking | undefined {
  const key = normalizeRef(ref);
  return BOOKINGS.find((b) => b.booking_ref === key);
}

export function findFlight(flightNo: string, date?: string): Flight | undefined {
  const key = normalizeFlightNo(flightNo);
  return FLIGHTS.find((f) => f.flight_no === key && (!date || f.date === date));
}

/** v6: a flight that is only listed as a rebooking option, so it has no status of its own. */
export function findAlternative(flightNo: string, date?: string): AlternativeFlight | undefined {
  const key = normalizeFlightNo(flightNo);
  return ALTERNATIVES.find((a) => a.flight_no === key && (!date || a.departure.slice(0, 10) === date));
}

export function flightForBooking(booking: Booking): Flight {
  const flight = findFlight(booking.flight_no, booking.date);
  if (!flight) throw new Error(`Mock data error: no flight for ${booking.booking_ref}`);
  return flight;
}

export function alternativesFor(flight: Flight): AlternativeFlight[] {
  const original = Date.parse(flight.scheduled_departure);
  const now = Date.parse(DEMO_NOW);
  const horizon = original + 72 * 3600 * 1000;
  return ALTERNATIVES.filter(
    (a) =>
      a.origin === flight.origin &&
      a.destination === flight.destination &&
      Date.parse(a.departure) > now &&
      Date.parse(a.departure) <= horizon,
  ).sort((a, b) => Date.parse(a.departure) - Date.parse(b.departure));
}
