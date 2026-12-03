import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core'

// Convention: token amounts and prices are numeric(78,0) (strings in TS, converted to bigint at the boundary)
// with explicit decimals columns. All times are UTC (timestamptz).
const amount = (name: string) => numeric(name, { precision: 78, scale: 0 })
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

export const predictionStatus = pgEnum('prediction_status', [
  'draft', // created by the AI, not committed yet
  'committed', // commit tx confirmed
  'posted', // already posted (or dry)
  'revealed', // reveal and scoring done
  'failed',
])

export const postStatus = pgEnum('post_status', [
  'pending_approval',
  'approved',
  'rejected',
  'posted',
  'failed',
])

export const priceSource = pgEnum('price_source', ['dex', 'oracle'])
export const costCategory = pgEnum('cost_category', ['llm', 'x_api', 'infra'])

// ---------------------------------------------------------------- indexer

export const ponsTokens = pgTable(
  'pons_tokens',
  {
    address: text('address').primaryKey(),
    curve: text('curve'), // bonding curve contract; CurveBuy/CurveSell events are emitted from here
    pairToken: text('pair_token'),
    creator: text('creator').notNull(),
    name: text('name'),
    symbol: text('symbol'),
    launchedAt: ts('launched_at').notNull(),
    graduatedAt: ts('graduated_at'),
    creatorTaxBps: integer('creator_tax_bps'),
    topHolderShareBps: integer('top_holder_share_bps'),
    redFlags: jsonb('red_flags').$type<string[]>().notNull().default([]),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
    launchpad: text('launchpad'), // Elysium launchpad name; null for Pons rows
  },
  (t) => [index('pons_tokens_launched_idx').on(t.launchedAt), index('pons_tokens_curve_idx').on(t.curve)],
)

export const ponsTrades = pgTable(
  'pons_trades',
  {
    id: text('id').primaryKey(), // `${txHash}-${logIndex}`
    token: text('token').notNull(),
    trader: text('trader').notNull(),
    side: text('side', { enum: ['buy', 'sell'] }).notNull(),
    tokenAmount: amount('token_amount').notNull(),
    quoteAmount: amount('quote_amount').notNull(),
    quoteDecimals: integer('quote_decimals').notNull(),
    at: ts('at').notNull(),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
  },
  (t) => [index('pons_trades_token_at_idx').on(t.token, t.at), index('pons_trades_at_idx').on(t.at)],
)

/** Last position processed by the indexer (one row per indexer name). */
export const indexerState = pgTable('indexer_state', {
  name: text('name').primaryKey(),
  lastBlock: bigint('last_block', { mode: 'bigint' }).notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
})

/** `Burned` event of the burn contract provided by PM. $ELYS always has 18 decimals (Pons token). */
export const burns = pgTable(
  'burns',
  {
    id: text('id').primaryKey(), // `${txHash}-${logIndex}`
    txHash: text('tx_hash').notNull(),
    elysBurned: amount('elys_burned').notNull(),
    pairSpent: amount('pair_spent').notNull(),
    at: ts('at').notNull(),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
  },
  (t) => [index('burns_at_idx').on(t.at)],
)

/**
 * Holder balances per Pons token (from Transfer events since launch). Used for holder concentration.
 * A balance can be negative when history is incomplete; such tokens get no concentration figure.
 */
export const tokenHolders = pgTable(
  'token_holders',
  {
    token: text('token').notNull(),
    holder: text('holder').notNull(),
    balance: amount('balance').notNull(),
  },
  (t) => [primaryKey({ columns: [t.token, t.holder] })],
)

export const whaleTransfers = pgTable(
  'whale_transfers',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull(),
    from: text('from').notNull(),
    to: text('to').notNull(),
    amount: amount('amount').notNull(),
    decimals: integer('decimals').notNull(),
    at: ts('at').notNull(),
    blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
  },
  (t) => [index('whale_transfers_at_idx').on(t.at)],
)

export const priceSnapshots = pgTable(
  'price_snapshots',
  {
    id: serial('id').primaryKey(),
    asset: text('asset').notNull(),
    source: priceSource('source').notNull(),
    price: amount('price').notNull(),
    decimals: integer('decimals').notNull(),
    roundId: amount('round_id'), // oracle only
    at: ts('at').notNull(),
  },
  (t) => [index('price_snapshots_asset_at_idx').on(t.asset, t.at)],
)

// ----------------------------------------------------------------- worker

export const predictions = pgTable(
  'predictions',
  {
    id: serial('id').primaryKey(),
    ledgerId: integer('ledger_id'), // id in ElysiaLedger after commit
    hash: text('hash').notNull(),
    status: predictionStatus('status').notNull().default('draft'),
    commitTxHash: text('commit_tx_hash'),
    committedAt: ts('committed_at'),
    maturesAt: ts('matures_at'),
    // Encrypted preimage (text, asset, direction, horizon, salt). The salt is never stored or logged in plaintext.
    preimageEncrypted: text('preimage_encrypted').notNull(),
    // Public data opened at reveal (the API never decrypts the preimage).
    revealedText: text('revealed_text'),
    revealedAsset: text('revealed_asset'),
    revealedDirection: integer('revealed_direction'), // 1 = up, 2 = down
    revealTxHash: text('reveal_tx_hash'),
    revealedAt: ts('revealed_at'),
    startRoundId: amount('start_round_id'), // legacy (Chainlink ledger)
    endRoundId: amount('end_round_id'), // legacy (Chainlink ledger)
    // Candle open prices sent in the reveal, 8 decimals. The candle times follow from committedAt and the horizon.
    startPrice: amount('start_price'),
    endPrice: amount('end_price'),
    won: boolean('won'),
    returnBps: integer('return_bps'),
    // true = the start or end price was too stale (market closed); revealed but not scored as win or loss.
    voided: boolean('voided').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('predictions_hash_uq').on(t.hash), index('predictions_status_idx').on(t.status)],
)

export const postQueue = pgTable(
  'post_queue',
  {
    id: serial('id').primaryKey(),
    kind: text('kind').notNull(), // e.g. prediction_of_the_day, daily_summary, mention_reply
    content: text('content').notNull(),
    status: postStatus('status').notNull().default('pending_approval'),
    riskguard: jsonb('riskguard').$type<{ allowed: boolean; reasons: string[]; requiresApproval: boolean }>(),
    predictionId: integer('prediction_id').references(() => predictions.id),
    scheduledAt: ts('scheduled_at'), // the public post is delayed 15 minutes after the Pro alert
    postedAt: ts('posted_at'),
    externalId: text('external_id'),
    replyTo: text('reply_to'), // id of the X post being replied to (mention_reply only)
    mode: text('mode', { enum: ['dry', 'live'] }).notNull().default('dry'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('post_queue_status_idx').on(t.status, t.scheduledAt)],
)

/** Signals API keys. Only the SHA-256 hash is stored; the plain key is shown once at creation. */
export const apiKeys = pgTable('api_keys', {
  id: serial('id').primaryKey(),
  keyHash: text('key_hash').notNull().unique(),
  label: text('label').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
})

/** KOLs who agreed to be scored. Only opted_in ones appear on the leaderboard. */
export const kolAccounts = pgTable('kol_accounts', {
  id: serial('id').primaryKey(),
  handle: text('handle').notNull().unique(), // lowercase, without @
  displayName: text('display_name').notNull(),
  optedIn: boolean('opted_in').notNull().default(true),
  createdAt: ts('created_at').notNull().defaultNow(),
})

/** A KOL's public call. source_url is required (evidence of the original call); the start price is taken from the oracle when recorded. */
export const kolCalls = pgTable(
  'kol_calls',
  {
    id: serial('id').primaryKey(),
    kolId: integer('kol_id')
      .notNull()
      .references(() => kolAccounts.id),
    text: text('text').notNull(),
    asset: text('asset').notNull(),
    direction: integer('direction').notNull(), // 1 = up, 2 = down
    madeAt: ts('made_at').notNull(),
    maturesAt: ts('matures_at').notNull(),
    sourceUrl: text('source_url').notNull(),
    startPrice: amount('start_price').notNull(),
    priceDecimals: integer('price_decimals').notNull(),
    endPrice: amount('end_price'),
    scoredAt: ts('scored_at'),
    won: boolean('won'),
    returnBps: integer('return_bps'), // raw price change; the direction of the call is applied in the API
  },
  (t) => [index('kol_calls_kol_idx').on(t.kolId)],
)

/** Single-use SIWE nonce (anti replay). */
export const authNonces = pgTable('auth_nonces', {
  nonce: text('nonce').primaryKey(),
  expiresAt: ts('expires_at').notNull(),
  usedAt: ts('used_at'),
})

/** Wallet login session. Only the SHA-256 hash of the token is stored. */
export const authSessions = pgTable(
  'auth_sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    address: text('address').notNull(), // checksummed
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [index('auth_sessions_address_idx').on(t.address)],
)

/** Free Ask Elysia credits used by $ELYS holders (per address per UTC month, `YYYY-MM`). */
export const askCreditUses = pgTable(
  'ask_credit_uses',
  {
    id: serial('id').primaryKey(),
    address: text('address').notNull(),
    month: text('month').notNull(),
    askedAddress: text('asked_address').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('ask_credit_uses_idx').on(t.address, t.month)],
)

/** Ask Elysia payments already used. tx_hash is unique: one payment = one report (anti replay). */
export const askPayments = pgTable('ask_payments', {
  txHash: text('tx_hash').primaryKey(),
  payer: text('payer').notNull(),
  amount: amount('amount').notNull(), // smallest USDG unit (6 decimals)
  askedAddress: text('asked_address').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
})

export const riskguardLog = pgTable('riskguard_log', {
  id: serial('id').primaryKey(),
  contentType: text('content_type').notNull(),
  contentHash: text('content_hash').notNull(),
  allowed: boolean('allowed').notNull(),
  reasons: jsonb('reasons').$type<string[]>().notNull().default([]),
  requiresApproval: boolean('requires_approval').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
})

export const costLog = pgTable(
  'cost_log',
  {
    id: serial('id').primaryKey(),
    category: costCategory('category').notNull(),
    ref: text('ref').notNull(), // model / endpoint / service
    tokensIn: integer('tokens_in'),
    tokensOut: integer('tokens_out'),
    usdMicros: bigint('usd_micros', { mode: 'bigint' }).notNull(), // 1e-6 USD
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('cost_log_cat_at_idx').on(t.category, t.createdAt)],
)

// ------------------------------------------------------------- Elysia Pro

/** Pro subscription per wallet address (checksummed). Active while `expires_at` is in the future. */
export const proSubscriptions = pgTable('pro_subscriptions', {
  address: text('address').primaryKey(),
  expiresAt: ts('expires_at').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
})

/** Claimed subscription payments (a tx hash can be used once only). */
export const proPayments = pgTable('pro_payments', {
  txHash: text('tx_hash').primaryKey(),
  payer: text('payer').notNull(),
  amount: amount('amount').notNull(), // smallest USDG unit (6 decimals)
  days: integer('days').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
})

/**
 * Pro alert: created when a post is approved (or auto-approved), 15 minutes BEFORE the public post on X.
 * Source of the SSE stream and Telegram delivery; `telegram_dispatched_at` marks that the fan-out to subscribers was done.
 */
export const proAlerts = pgTable(
  'pro_alerts',
  {
    id: serial('id').primaryKey(),
    postId: integer('post_id')
      .notNull()
      .unique()
      .references(() => postQueue.id),
    kind: text('kind').notNull(),
    content: text('content').notNull(),
    publicAt: ts('public_at'), // scheduled public post time on X
    createdAt: ts('created_at').notNull().defaultNow(),
    telegramDispatchedAt: ts('telegram_dispatched_at'),
  },
  (t) => [index('pro_alerts_dispatch_idx').on(t.telegramDispatchedAt)],
)

/** A subscriber's private Telegram chat (one address, one chat). */
export const telegramLinks = pgTable('telegram_links', {
  address: text('address').primaryKey(),
  chatId: text('chat_id').notNull().unique(),
  linkedAt: ts('linked_at').notNull().defaultNow(),
})

/** Single-use code to link a Telegram chat to a wallet address (`/start <code>` to the bot). */
export const telegramLinkCodes = pgTable('telegram_link_codes', {
  code: text('code').primaryKey(),
  address: text('address').notNull(),
  expiresAt: ts('expires_at').notNull(),
})

/** Sponsored content ($750 per report): client note and payment proof. The posted text is in post_queue (kind sponsored). */
export const sponsoredReports = pgTable('sponsored_reports', {
  id: serial('id').primaryKey(),
  client: text('client').notNull(),
  token: text('token').notNull(),
  paymentRef: text('payment_ref').notNull(), // tx hash, invoice number and so on
  postId: integer('post_id').references(() => postQueue.id),
  createdAt: ts('created_at').notNull().defaultNow(),
})
