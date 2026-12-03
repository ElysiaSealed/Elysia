'use client'

import { useState } from 'react'
import { ELYSIA_CA, ELYSIA_CA_URL } from '@/lib/site'

/** Contract address for $ELYSIA with a copy button; renders nothing until the token address is set. */
export function ContractPill() {
  const [status, setStatus] = useState('Copy')
  if (!ELYSIA_CA || !ELYSIA_CA_URL) return null

  async function copy() {
    try {
      await navigator.clipboard.writeText(ELYSIA_CA)
      setStatus('Copied')
    } catch {
      setStatus('Failed')
    }
    setTimeout(() => setStatus('Copy'), 2000)
  }

  return (
    <div className="ca">
      <a href={ELYSIA_CA_URL} target="_blank" rel="noopener" aria-label={`$ELYSIA contract address ${ELYSIA_CA}, open in explorer`}>
        {ELYSIA_CA}
      </a>
      <button type="button" onClick={copy} aria-label="Copy contract address">
        <span aria-live="polite">{status}</span>
      </button>
    </div>
  )
}
