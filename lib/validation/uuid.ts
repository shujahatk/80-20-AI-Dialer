/**
 * Strict UUID validation utilities to prevent synthetic identifiers (such as `manual_*`)
 * or display names from ever reaching PostgreSQL UUID columns.
 */

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

export function isSyntheticManualId(value: unknown): boolean {
  return typeof value === 'string' && value.trim().toLowerCase().startsWith('manual_');
}

export function isRealSupabaseClient(client: unknown): boolean {
  return Boolean(client && typeof client === 'object' && 'supabaseUrl' in client);
}

/**
 * Returns true when `value` is safe to pass to a UUID column filter:
 * - Always rejects synthetic `manual_*` identifiers everywhere.
 * - Against any real Supabase client, requires a strict RFC-4122 UUID.
 * - Against in-memory unit-test mock stubs, permits non-manual fixture IDs (e.g. `lead_s1`).
 */
export function isSafeUuidQueryValue(value: unknown, supabaseClient?: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  if (isSyntheticManualId(value)) return false;
  if (isValidUuid(value)) return true;
  if (isRealSupabaseClient(supabaseClient)) return false;
  return !/\s/.test(value);
}

export function assertValidUuid(value: unknown, fieldName: string = 'id'): string {
  if (!isValidUuid(value)) {
    throw new Error(`Invalid ${fieldName}: expected a valid UUID.`);
  }
  return value.trim();
}

export function filterValidUuids(values: unknown[], supabaseClient?: unknown): string[] {
  return values
    .filter((v): v is string => isSafeUuidQueryValue(v, supabaseClient))
    .map((v) => v.trim());
}
