import { z } from 'zod'

// Env values are often pasted into a dashboard with spaces or quotes: strip them before validation.
const clean = (v: unknown) => (typeof v === 'string' ? v.trim().replace(/^["']+|["']+$/g, '').trim() : v)
export const addr = z.preprocess(clean, z.string().regex(/^0x[0-9a-fA-F]{40}$/))
export const envSchema = z
  .object({
    DATABASE_URL: z.string().min(1),
    /** No value: use the RPC of the selected chain (CHAINS[CHAIN_ENV].rpc). */
    RPC_URL: z.string().url().optional(),
    /** Default: Elysium mainnet (99901). The Robinhood chains are selectable only explicitly. */
    CHAIN_ENV: z.enum(['testnet', 'mainnet', 'elysium']).default('elysium'),
    PONS_FACTORY: z.string().optional(),
    /** First block when there is no cursor. Empty = start at the chain head (no backfill). */
    INDEXER_START_BLOCK: z.coerce.bigint().optional(),
    INDEXER_CHUNK_BLOCKS: z.coerce.bigint().default(2000n),
    INDEXER_POLL_SECONDS: z.coerce.number().int().positive().default(10),
    /** Pause ingestion above this database size in MB (Supabase free plan: 500 MB, read-only above it). */
    DB_SIZE_LIMIT_MB: z.coerce.number().int().positive().default(420),
    HIGH_CREATOR_TAX_BPS: z.coerce.number().int().nonnegative().default(500),
    /** One holder (outside curve and pool) with at least this share of total supply = red flag "Holders concentrated". */
    HOLDER_CONCENTRATED_BPS: z.coerce.number().int().min(1).max(10_000).default(2000),
    /** Token transfers are only tracked for tokens launched in the last N days (limits the getLogs load). */
    HOLDER_TRACK_DAYS: z.coerce.number().int().min(1).default(7),
    /** Whale transfers: JSON [{"address":"0x..","symbol":"NVDA","decimals":18,"feed":"0x.."}]; empty = mainnet NVDA. */
    WHALE_TOKENS: z.string().optional(),
    WHALE_MIN_USD: z.coerce.number().positive().default(100_000),
    /** Burn contract address (provided by PM); empty = burn reader disabled. */
    BURN_CONTRACT_ADDRESS: addr.optional().or(z.literal('')),
    /** $ELYS token address. Set (with BURN_CONTRACT_ADDRESS empty) = burns are read from Transfers to the zero address or 0x…dEaD. */
    ELYS_TOKEN_ADDRESS: addr.optional().or(z.literal('')),
    /** Optional: only count burns from this address (e.g. the wallet that burns). Empty = all burns. */
    BURN_FROM_ADDRESS: addr.optional().or(z.literal('')),
    /** Burns below this amount (whole $ELYS units) are ignored: stops dust burns from bloating the table. */
    BURN_MIN_ELYS: z.coerce.bigint().nonnegative().default(1n),
  })

