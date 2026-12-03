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
      <button type="button" onClick={copy} aria-label="Copy contract address" title={status}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {status === 'Copied' ? (
            <path d="M5 13l4 4L19 7" />
          ) : status === 'Failed' ? (
            <path d="M6 6l12 12M18 6L6 18" />
          ) : (
            <>
              <rect x="9" y="9" width="11" height="11" rx="2" />
              <path d="M5 15V6a2 2 0 0 1 2-2h8" />
            </>
          )}
        </svg>
        <span className="sr-only" aria-live="polite">{status === 'Copy' ? '' : status}</span>
      </button>
    </div>
  )
}
