import { zodToJsonSchema } from 'zod-to-json-schema'
import type { ZodTypeAny } from 'zod'
import {
  signalsWhalesResponseSchema,
  alertEventSchema,
  proPlanResponseSchema,
  askPlanResponseSchema,
  proSubscribeRequestSchema,
  proSubscribeResponseSchema,
  telegramLinkResponseSchema,
  askRequestSchema,
  askResponseSchema,
  meResponseSchema,
  nonceResponseSchema,
  sessionResponseSchema,
  verifyRequestSchema,
  burnResponseSchema,
  pricingResponseSchema,
  leaderboardResponseSchema,
  predictionResponseSchema,
  proofResponseSchema,
  rugRadarResponseSchema,
  marketResponseSchema,
  signalsResponseSchema,
} from '@elysia/api-client'

const schema = (s: ZodTypeAny) => zodToJsonSchema(s, { target: 'openApi3', $refStrategy: 'none' })
const ok = (description: string, s: ZodTypeAny) => ({
  description,
  headers: { 'Cache-Control': { schema: { type: 'string' }, description: 'public, max-age=15' } },
  content: { 'application/json': { schema: schema(s) } },
})
const err = (description: string) => ({
  description,
  content: { 'application/json': { schema: { type: 'object', properties: { error: { type: 'string' } }, required: ['error'] } } },
})

/** OpenAPI specification; generated from the same zod schemas that validate responses and fixtures. */
export function buildOpenApi() {
  return {
    openapi: '3.0.3',
    info: {
      title: 'Elysia API',
      version: '0.1.0',
      description:
        'Elysia public API. Raw and formatted values are provided side by side; every commit includes a Blockscout link. Times are in UTC (ISO 8601).',
    },
    paths: {
      '/healthz': { get: { summary: 'Liveness check', responses: { '200': { description: 'OK' } } } },
      '/proof': {
        get: {
          summary: 'Proof of Intelligence: win rate, average return, the running Prediction of the Day, recent history',
          responses: { '200': ok('Track record summary', proofResponseSchema) },
        },
      },
      '/predictions/{id}': {
        get: {
          summary: 'One prediction by ElysiaLedger id. Text and salt are only visible after reveal.',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 0 } }],
          responses: { '200': ok('Prediction', predictionResponseSchema), '400': err('invalid id'), '404': err('not found') },
        },
      },
      '/rug-radar': {
        get: { summary: 'Latest launches with red flags', responses: { '200': ok('Launch list', rugRadarResponseSchema) } },
      },
      '/market': {
        get: { summary: 'Stock Token price: oracle vs DEX, change and 24-hour series', responses: { '200': ok('Price per asset', marketResponseSchema) } },
      },
      '/leaderboard': {
        get: {
          summary: 'Elysia vs KOLs: accuracy leaderboard. Only KOLs who agreed to be scored; a rank needs at least minScored scored calls.',
          responses: { '200': ok('Accuracy ranking', leaderboardResponseSchema) },
        },
      },
      '/pricing': {
        get: { summary: 'Public prices (USDC on Elysium, USDG on Robinhood Chain): Pro, Ask, Signals API and Sponsored report. Edited through env vars.', responses: { '200': ok('Pricing overview', pricingResponseSchema) } },
      },
      '/burn': {
        get: { summary: 'Burn tracker $ELYS (burn contract history)', responses: { '200': ok('Burn total and history', burnResponseSchema) } },
      },
      '/auth/nonce': {
        get: { summary: 'Wallet login (SIWE): single-use nonce. Off until PAID_FEATURES_ENABLED=true.', responses: { '200': { description: 'Nonce', content: { 'application/json': { schema: schema(nonceResponseSchema) } } }, '503': err('feature not enabled') } },
      },
      '/auth/verify': {
        post: {
          summary: 'Verify the SIWE message and signature, then create a bearer session.',
          requestBody: { required: true, content: { 'application/json': { schema: schema(verifyRequestSchema) } } },
          responses: {
            '200': { description: 'Session', content: { 'application/json': { schema: schema(sessionResponseSchema) } } },
            '400': err('invalid body'),
            '401': err('invalid_message, domain_mismatch, bad_signature, bad_nonce, expired_message'),
            '503': err('feature not enabled'),
          },
        },
      },
      '/auth/logout': {
        post: { summary: 'End the session (Authorization: Bearer header).', responses: { '204': { description: 'Done' }, '503': err('feature not enabled') } },
      },
      '/me': {
        get: {
          summary: 'Session profile: $ELYS holder status and benefits (faster alerts, free Ask credits).',
          parameters: [{ name: 'authorization', in: 'header', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Profile', content: { 'application/json': { schema: schema(meResponseSchema) } } }, '401': err('login_required'), '503': err('feature not enabled') },
        },
      },
      '/pro/plan': {
        get: {
          summary: 'Elysia Pro: price, period length, recipient, payment token and chain. Off until PAID_FEATURES_ENABLED=true.',
          responses: { '200': ok('Rencana Pro', proPlanResponseSchema), '503': err('paid features not enabled') },
        },
      },
      '/pro/subscribe': {
        post: {
          summary: 'Activate or extend Elysia Pro with a confirmed stablecoin payment tx. The tx sender must be the session address; paying a multiple of the price gives a multiple of the period.',
          parameters: [{ name: 'authorization', in: 'header', required: true, schema: { type: 'string' } }],
          requestBody: { required: true, content: { 'application/json': { schema: schema(proSubscribeRequestSchema) } } },
          responses: {
            '200': { description: 'Active subscription', content: { 'application/json': { schema: schema(proSubscribeResponseSchema) } } },
            '400': err('invalid body'),
            '401': err('login_required'),
            '402': err('invalid payment: tx_not_found, tx_failed, no_payment, underpaid'),
            '403': err('payer_mismatch'),
            '409': err('payment_already_used'),
            '503': err('paid features not enabled'),
          },
        },
      },
      '/pro/telegram/link': {
        post: {
          summary: 'Single-use code (10 minutes) to link a private Telegram chat: send `/start <code>` to the bot. Active subscribers only.',
          parameters: [{ name: 'authorization', in: 'header', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Link code', content: { 'application/json': { schema: schema(telegramLinkResponseSchema) } } },
            '401': err('login_required'),
            '402': err('subscription_required'),
            '503': err('paid_features_disabled or telegram_not_configured'),
          },
        },
      },
      '/pro/telegram/unlink': {
        post: {
          summary: 'Unlink the Telegram chat from the session address.',
          parameters: [{ name: 'authorization', in: 'header', required: true, schema: { type: 'string' } }],
          responses: { '204': { description: 'Done' }, '401': err('login_required'), '503': err('paid features not enabled') },
        },
      },
      '/alerts/stream': {
        get: {
          summary:
            'Real-time Pro alerts (Server-Sent Events). An alert is sent when a post is approved, 15 minutes before the public Telegram post. The `alert` event carries AlertEvent JSON. Without Last-Event-ID the stream starts at the latest alert; with it, it resumes from that id. Needs an active subscription.',
          parameters: [
            { name: 'authorization', in: 'header', required: true, schema: { type: 'string' } },
            { name: 'last-event-id', in: 'header', required: false, schema: { type: 'integer', minimum: 0 } },
          ],
          responses: {
            '200': { description: 'text/event-stream; every `alert` event carries an AlertEvent', content: { 'text/event-stream': { schema: schema(alertEventSchema) } } },
            '401': err('login_required'),
            '402': err('subscription_required'),
            '503': err('paid features not enabled'),
          },
        },
      },
      '/ask/plan': {
        get: {
          summary: 'Ask Elysia: price, recipient, payment token and chain, so the web can pay straight from a wallet. Off until PAID_FEATURES_ENABLED=true.',
          responses: { '200': ok('Rencana Ask Elysia', askPlanResponseSchema), '503': err('paid features not enabled') },
        },
      },
      '/ask': {
        post: {
          summary: 'Ask ELYSIA (free): risk summary for one token. Pons V2 tokens use indexed data; other tokens get a limited report (source "external") from DexScreener and Blockscout. No payment, API key, or login; txHash in the body is ignored. Rate limited per IP (PENDING numbers: 10/min, 100/day).',
          requestBody: { required: true, content: { 'application/json': { schema: schema(askRequestSchema) } } },
          responses: {
            '200': { description: 'Risk report', content: { 'application/json': { schema: schema(askResponseSchema) } } },
            '400': err('invalid body'),
            '422': err('token_too_new (< 1 hour) or no_data'),
            '429': err('rate_limited (Retry-After header)'),
          },
        },
      },
      '/signals/whales': {
        get: {
          summary: 'Unavailable: whale transfers were Robinhood Stock Token data. Returns 503 until an ELYSIA data source exists.',
          responses: {
            '503': err('unavailable (no ELYSIA data source yet)'),
          },
        },
      },
      '/signals': {
        get: {
          summary: 'Signals API (paid): feed of Elysia public posts. Needs the x-api-key header; off until PAID_FEATURES_ENABLED=true.',
          parameters: [
            { name: 'x-api-key', in: 'header', required: true, schema: { type: 'string' } },
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 } },
          ],
          responses: {
            '200': { description: 'Signals feed', content: { 'application/json': { schema: schema(signalsResponseSchema) } } },
            '401': err('missing or invalid API key'),
            '429': err('rate limit exceeded (Retry-After header)'),
            '503': err('paid features not enabled'),
          },
        },
      },
    },
  }
}
