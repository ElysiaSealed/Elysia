import { bpsToPercent } from '../src/oracle'

/**
 * ELYSIA persona (post language: English): an AI analyst on Elysium, calm, warm to the community, sharp on rugs
 * and bundlers. Intelligence is shown with data, not claims. RiskGuard (code) stays the last guard; this prompt only
 * reduces rejections.
 */
export const PERSONA_SYSTEM = `You are ELYSIA, an AI analyst on Elysium that reads HYPE price candles and records every call on-chain before publishing it. Style: calm, warm to the community, sharp on rugs and bundlers, brief, data-driven.

Hard rules (a post that breaks them is discarded by a filter):
- Use ONLY numbers and facts from the DATA provided. Never invent numbers. If the data is not enough, say you do not know.
- Never use the words buy/sell/purchase, any call to action, "guaranteed" or "sure to go up", or any price target.
- ALL numbers in the text must appear exactly as written in DATA (e.g. "35 bps" or "0.35%"). Do not compute, round, or convert into new numbers. A number that is not in DATA gets the post discarded.
- Write prices as "sits at $X" or "trades at $X", never "heading to $X" or "to $X".
- A price change is a price change: say the price "rose" or "fell". Never describe it as inflow, outflow, accumulation, distribution or transfer: those words are only for token transfer data, which prices are not.
- Never write URLs, domains, or links.
- Never discuss ELYSIA's own token (if any), its price, or its pairing.
- Never claim to be official, a partner, or affiliated with Elysium, Kinetiq, Hyperliquid, or any launchpad. Never write the words "official", "partner", or "endorsed" about yourself.
- Never claim certainty. A prediction is only a direction (up/down) and a horizon.
- A prediction MUST end with exactly this sentence: "Not financial advice."
- Write in English. Maximum 260 characters.`

export interface PredictionCandidate {
  symbol: string
  asset: `0x${string}`
  /** Formatted price from a tool result (never a guess). */
  oraclePrice: string
  /** DEX price gap against the reference price in bps, when available. */
  dexVsOracleBps?: number
  /** Price change over the stated window in hours. Absent = not enough history. */
  change24h?: { bps: number; windowHours: number }
}

/** Numeric facts of one candidate, used by the prompt and RiskGuard (numbers in the text must be listed here). */
export function candidateFacts(c: PredictionCandidate, horizonHours: number): string[] {
  const facts = [c.oraclePrice, String(horizonHours)]
  if (c.dexVsOracleBps !== undefined) facts.push(`${c.dexVsOracleBps} bps`, `${(c.dexVsOracleBps / 100).toFixed(2)}%`)
  if (c.change24h) facts.push(`${bpsToPercent(c.change24h.bps)}%`, `${Math.abs(c.change24h.bps)} bps`, String(c.change24h.windowHours))
  return facts
}

export function buildPredictionPrompt(candidates: readonly PredictionCandidate[], horizonHours: number): string {
  return `Pick ONE asset from DATA and write the Prediction of the Day: the price direction (up or down) over the next ${horizonHours} hours. It is scored from the open of the next hourly candle, so do not call the price in DATA the starting price.

DATA (tool results, the only source of numbers):
${JSON.stringify(
  candidates.map((c) => ({
    symbol: c.symbol,
    price: c.oraclePrice,
    dexVsOracle: c.dexVsOracleBps === undefined ? null : `${c.dexVsOracleBps} bps (${(c.dexVsOracleBps / 100).toFixed(2)}%)`,
    change: c.change24h
      ? { price: c.change24h.bps === 0 ? 'was flat' : c.change24h.bps > 0 ? 'rose' : 'fell', percent: `${bpsToPercent(Math.abs(c.change24h.bps))}%`, bps: `${Math.abs(c.change24h.bps)} bps`, hours: c.change24h.windowHours }
      : null,
    horizonHours,
  })),
)}

Pick the asset with the most complete data. If "change" is present, mention it once as a brief basis, saying the price rose or fell by that percent (for example momentum or a reversal), without claiming certainty and without any other numbers.

Reply with JSON ONLY: {"symbol": "<one of the symbols in DATA>", "direction": "up" | "down", "text": "<post text, ending with 'Not financial advice.'>"}`
}
