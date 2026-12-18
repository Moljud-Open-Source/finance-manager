import type { SqlParam } from "../deps/databases.ts";
import type { User } from "./auth.ts";
import type { Fields } from "./http.ts";

// Reading what a request sends. Each reader returns the clean value, or records
// a message for that field in `fields` and returns a placeholder.

export const MAX_CENTS = 100_000_000_000_00; // R$ 100 billion: far below what a whole number can hold exactly

export class Reader {
  readonly fields: Fields = {};
  private readonly body: Record<string, unknown>;
  constructor(body: Record<string, unknown>) {
    this.body = body;
  }

  get ok(): boolean {
    return Object.keys(this.fields).length === 0;
  }

  has(name: string): boolean {
    return this.body[name] !== undefined;
  }

  text(name: string, label: string, max: number, required = false): string {
    const value = this.body[name];
    if (value !== undefined && value !== null && typeof value !== "string") {
      this.fields[name] = `${label}: send a text.`;
      return "";
    }
    const clean = typeof value === "string" ? value.trim() : "";
    if (required && clean === "") this.fields[name] = `Fill in the ${label.toLowerCase()}.`;
    else if (clean.length > max) this.fields[name] = `${label} has at most ${max} characters.`;
    return clean;
  }

  cents(name: string, label = "Amount", allowZero = false): number {
    const value = this.body[name];
    if (!Number.isInteger(value) || (value as number) < (allowZero ? 0 : 1) || (value as number) > MAX_CENTS) {
      this.fields[name] = `${label}: enter ${allowZero ? "a valid amount" : "an amount greater than zero"}.`;
      return 0;
    }
    return value as number;
  }

  /** A balance may be negative (an overdrawn account). */
  signedCents(name: string, label: string): number {
    const value = this.body[name] ?? 0;
    if (!Number.isInteger(value) || Math.abs(value as number) > MAX_CENTS) {
      this.fields[name] = `${label}: enter a valid amount.`;
      return 0;
    }
    return value as number;
  }

  date(name: string, label: string): string {
    const value = this.body[name];
    if (!validDate(value)) {
      this.fields[name] = `${label}: enter a valid date.`;
      return "";
    }
    return value;
  }

  bool(name: string, fallback: boolean): boolean {
    const value = this.body[name];
    if (value === undefined) return fallback;
    if (typeof value !== "boolean") this.fields[name] = "Send true or false.";
    return value === true;
  }

  oneOf<T extends string>(name: string, options: readonly T[], message: string): T {
    const value = this.body[name];
    if (!options.includes(value as T)) {
      this.fields[name] = message;
      return options[0];
    }
    return value as T;
  }

  int(name: string, min: number, max: number, fallback: number, message: string): number {
    const value = this.body[name] ?? fallback;
    if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
      this.fields[name] = message;
      return fallback;
    }
    return value as number;
  }

  /** An id, or null when empty and `optional`. Whether it exists is checked against the database later. */
  id(name: string, label: string, optional = false): string | null {
    const value = this.body[name];
    if ((value === undefined || value === null || value === "") && optional) return null;
    if (typeof value !== "string" || !/^[a-z]{1,4}_[a-z0-9_]{1,40}$/.test(value)) {
      this.fields[name] = `Choose the ${label.toLowerCase()}.`;
      return null;
    }
    return value;
  }

  ids(name: string, max = 500): string[] {
    const value = this.body[name];
    if (!Array.isArray(value) || value.length === 0 || value.length > max || !value.every((item) => typeof item === "string" && /^[a-z]{1,4}_[a-z0-9_]{1,40}$/.test(item))) {
      this.fields[name] = "Choose at least one item.";
      return [];
    }
    return [...new Set(value as string[])];
  }

  raw(name: string): unknown {
    return this.body[name];
  }

  fail(name: string, message: string): void {
    this.fields[name] = message;
  }
}

export function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value && value >= "2000-01-01" && value <= "2100-12-31";
}

/** Today in Brazil (UTC−3), as YYYY-MM-DD. */
export function today(now = Date.now()): string {
  return new Date(now - 3 * 3600_000).toISOString().slice(0, 10);
}

/** YYYY-MM-DD plus some months, keeping the day when the month has it (31/01 + 1 month = 28/02). */
export function addMonths(date: string, months: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const first = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, last));
  return first.toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** A line of the change history, written in the same batch as the change. */
export function audit(user: User, action: string, entity: string, id: string, detail: string): [string, ...SqlParam[]] {
  return ["INSERT INTO audit (at, who, action, entity, entity_id, detail) VALUES (?, ?, ?, ?, ?, ?)", Date.now(), user.email, action, entity, id, detail.slice(0, 500)];
}

export const brl = (cents: number): string =>
  `R$ ${(cents / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "?, ?, ?" for a list of parameters. */
export const marks = (count: number): string => Array(count).fill("?").join(", ");
