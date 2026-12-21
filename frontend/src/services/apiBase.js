const SAME_ORIGIN_VALUES = new Set(['same-origin', '/'])

/**
 * Resolve the stateless API base.
 *
 * - empty/unset: Supabase-only mode (existing behaviour)
 * - `same-origin` or `/`: call the API on the current origin (`/api/...`)
 * - any other value: an external API origin, e.g. `http://localhost:4000`
 */
export function apiBase() {
  const value = String(import.meta.env.VITE_API_URL || '').trim()
  if (SAME_ORIGIN_VALUES.has(value)) return ''
  return value.replace(/\/+$/, '')
}

export function isApiConfigured() {
  return Boolean(String(import.meta.env.VITE_API_URL || '').trim())
}
