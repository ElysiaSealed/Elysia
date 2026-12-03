/** All times are UTC. */
export function fmtUtc(iso: string): string {
  const d = new Date(iso)
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`
}

export function fmtAge(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
  return `${Math.floor(seconds / 86_400)}d ${Math.floor((seconds % 86_400) / 3600)}h`
}

export function shortHash(h: string): string {
  return `${h.slice(0, 10)}…${h.slice(-8)}`
}

export function bpsText(bps: number | null): string {
  return bps === null ? 'n/a' : `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 2)}%`
}

/** The API rounds horizons to whole days; the daily call is 24 hours. */
/** Decimal string of a token amount: thousands separators, at most 4 decimals (cut, never rounded up). */
export function fmtTokens(formatted: string): string {
  const [int = '0', frac = ''] = formatted.split('.')
  const cut = frac.slice(0, 4).replace(/0+$/, '')
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  if (cut) return `${grouped}.${cut}`
  return int === '0' && /[1-9]/.test(frac) ? '<0.0001' : grouped
}

export const horizonLabel = (days: number) => (days === 1 ? '24 hours' : `${days} days`)
