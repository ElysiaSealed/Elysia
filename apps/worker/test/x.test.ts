import { describe, expect, it } from 'vitest'
import { XApiError, createXClient, oauthHeader, verifyCredentials, type XCredentials } from '../src/x'

const CREDS: XCredentials = { apiKey: 'ck', apiSecret: 'cs', accessToken: 'at', accessSecret: 'as' }

const reply = (status: number, body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })

describe('oauthHeader (OAuth 1.0a)', () => {
  it('includes the required parameters, sorted, and the signature; fixed value for a fixed nonce and time', () => {
    const h = oauthHeader('POST', 'https://api.x.com/2/tweets', CREDS, 'abc123', 1_700_000_000)
    expect(h.startsWith('OAuth ')).toBe(true)
    expect(h).toContain('oauth_consumer_key="ck"')
    expect(h).toContain('oauth_nonce="abc123"')
    expect(h).toContain('oauth_signature_method="HMAC-SHA1"')
    expect(h).toContain('oauth_timestamp="1700000000"')
    expect(h).toContain('oauth_token="at"')
    expect(h).toContain('oauth_version="1.0"')
    expect(h).toMatch(/oauth_signature="[A-Za-z0-9%]+"/)
    expect(oauthHeader('POST', 'https://api.x.com/2/tweets', CREDS, 'abc123', 1_700_000_000)).toBe(h)
  })

  it('the signature changes when the secret, nonce or URL changes; the secret is not in the header', () => {
    const base = oauthHeader('POST', 'https://api.x.com/2/tweets', CREDS, 'n', 1)
    expect(oauthHeader('POST', 'https://api.x.com/2/tweets', { ...CREDS, accessSecret: 'other' }, 'n', 1)).not.toBe(base)
    expect(oauthHeader('POST', 'https://api.x.com/2/tweets', CREDS, 'm', 1)).not.toBe(base)
    expect(oauthHeader('POST', 'https://api.x.com/2/other', CREDS, 'n', 1)).not.toBe(base)
    expect(base).not.toContain('cs')
    expect(base).not.toContain('"as"')
  })
})

describe('createXClient.post', () => {
  it('sends the text and returns the post id', async () => {
    let seen: { url: string; init: RequestInit } | null = null
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen = { url, init }
      return reply(201, { data: { id: '1234567890', text: 'halo' } })
    }) as unknown as typeof fetch
    const r = await createXClient(CREDS, fetchFn).post('halo')
    expect(r).toEqual({ id: '1234567890' })
    expect(seen!.url).toBe('https://api.x.com/2/tweets')
    expect(JSON.parse(String(seen!.init.body))).toEqual({ text: 'halo' })
    expect((seen!.init.headers as Record<string, string>).authorization).toMatch(/^OAuth /)
  })

  it('a reply carries in_reply_to_tweet_id', async () => {
    let body = ''
    const fetchFn = (async (_u: string, init: RequestInit) => {
      body = String(init.body)
      return reply(201, { data: { id: '42' } })
    }) as unknown as typeof fetch
    await createXClient(CREDS, fetchFn).post('answer', { replyTo: '99' })
    expect(JSON.parse(body)).toEqual({ text: 'answer', reply: { in_reply_to_tweet_id: '99' } })
  })

  it('429, 5xx and a dropped network = transient (may be retried)', async () => {
    for (const make of [() => reply(429, {}), () => reply(503, {}), () => Promise.reject(new Error('dropped'))]) {
      const fetchFn = (async () => make()) as unknown as typeof fetch
      await expect(createXClient(CREDS, fetchFn).post('x')).rejects.toMatchObject({ retryable: true })
    }
  })

  it('other 4xx = permanent and carries the error body; keys are not in the message', async () => {
    const fetchFn = (async () => reply(403, { detail: 'You are not allowed to create a Tweet with duplicate content.' })) as unknown as typeof fetch
    const err = await createXClient(CREDS, fetchFn).post('x').catch((e) => e)
    expect(err).toBeInstanceOf(XApiError)
    expect(err.retryable).toBe(false)
    expect(err.status).toBe(403)
    expect(err.message).toContain('duplicate content')
    expect(err.message).not.toContain('cs')
  })

  it('flags a locked account or refused keys, but not other 4xx', async () => {
    const cases: [number, string, boolean][] = [
      [403, 'Your account is temporarily locked.', true],
      [401, 'Unauthorized', true],
      [403, 'duplicate content', false],
      [400, 'bad request', false],
    ]
    for (const [status, detail, accountBlocked] of cases) {
      const fetchFn = (async () => reply(status, { detail })) as unknown as typeof fetch
      await expect(createXClient(CREDS, fetchFn).post('x')).rejects.toMatchObject({ retryable: false, accountBlocked })
    }
  })

  it('an unrecognised success response is rejected', async () => {
    const fetchFn = (async () => reply(200, { odd: true })) as unknown as typeof fetch
    await expect(createXClient(CREDS, fetchFn).post('x')).rejects.toMatchObject({ retryable: false })
  })
})

describe('verifyCredentials', () => {
  it('GET /2/users/me with the OAuth header returns the account', async () => {
    let seen: { url: string; init: RequestInit } | null = null
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen = { url, init }
      return reply(200, { data: { id: '77', username: 'elysia_test' } })
    }) as unknown as typeof fetch
    expect(await verifyCredentials(CREDS, fetchFn)).toEqual({ id: '77', username: 'elysia_test' })
    expect(seen!.url).toBe('https://api.x.com/2/users/me')
    expect(seen!.init.method).toBe('GET')
    expect((seen!.init.headers as Record<string, string>).authorization).toMatch(/^OAuth /)
  })

  it('401 = keys rejected (permanent); carries the error body without keys', async () => {
    const fetchFn = (async () => reply(401, { title: 'Unauthorized' })) as unknown as typeof fetch
    const err = await verifyCredentials(CREDS, fetchFn).catch((e) => e)
    expect(err).toBeInstanceOf(XApiError)
    expect(err).toMatchObject({ status: 401, retryable: false })
    expect(err.message).toContain('Unauthorized')
    expect(err.message).not.toContain('cs')
  })

  it('429, 5xx and a dropped network = transient', async () => {
    for (const make of [() => reply(429, {}), () => reply(502, {}), () => Promise.reject(new Error('dropped'))]) {
      const fetchFn = (async () => make()) as unknown as typeof fetch
      await expect(verifyCredentials(CREDS, fetchFn)).rejects.toMatchObject({ retryable: true })
    }
  })

  it('an unrecognised success response is rejected', async () => {
    const fetchFn = (async () => reply(200, { odd: true })) as unknown as typeof fetch
    await expect(verifyCredentials(CREDS, fetchFn)).rejects.toMatchObject({ retryable: false })
  })
})
