// Deployment configuration: SITE_URL (without trailing slash) and X_HANDLE (without @).
export const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000').replace(/\/$/, '')

/** ELYSIA X handle (public). Final handle is PENDING: no default, set via env once decided. */
export const X_HANDLE = process.env.NEXT_PUBLIC_X_HANDLE || ''

/** Empty handle (when explicitly cleared) points "Follow on X" links to "#". */
export const X_URL = X_HANDLE ? `https://x.com/${X_HANDLE}` : '#'

/** ELYSIA public Telegram channel (https://t.me/ElysiaAlert), set via env. "#" until set. */
export const TELEGRAM_URL = process.env.NEXT_PUBLIC_TELEGRAM_URL || '#'

/** Montra launchpad on Elysium. Domain given by the developer; keep it exact, look-alike domains exist. */
export const MONTRA_URL = 'https://montramarkets.xyz/'

/** Official token contract address. Empty or malformed = ContractPill renders nothing. */
const RAW_CA = process.env.NEXT_PUBLIC_ELYSIA_CA || ''
export const ELYSIA_CA = /^0x[0-9a-fA-F]{40}$/.test(RAW_CA) ? RAW_CA : ''

/** Elysium mainnet (99901) explorer page of the token. NEXT_PUBLIC_ELYSIA_CA_URL overrides it. */
export const ELYSIA_CA_URL = ELYSIA_CA ? process.env.NEXT_PUBLIC_ELYSIA_CA_URL || `https://elysium.kinetiq.xyz/explorer/address/${ELYSIA_CA}` : ''

/** ElysiaLedger on Elysium mainnet; mirrors packages/contracts-abi/addresses/elysium.json (checked by a test). */
export const LEDGER_ADDRESS = '0x89D5E9A903af6dA38977BaD6954E0Bd380429B53'
export const LEDGER_URL = `https://elysium.kinetiq.xyz/explorer/address/${LEDGER_ADDRESS}`
