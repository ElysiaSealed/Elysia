'use client'

import { useEffect } from 'react'
import type { NxData } from '@/lib/nx-data'

/**
 * Runs the design's motion script and 3D scene once after hydration.
 * Same order as the original HTML: motion script first (defines window.__NX), then the three.js module.
 *
 * The design script attaches global observers and listeners to the DOM present when it runs, so it cannot run again.
 * If the user returns to the landing page through client-side navigation (Back from /pro and so on), the new DOM
 * is not wired and every [data-reveal] element stays hidden (blank page).
 * In that case the page is fully reloaded.
 */
export function LandingEffects({ data }: { data: NxData }) {
  useEffect(() => {
    const w = window as unknown as { __NX_BOOTED?: boolean; __NX_LEFT_AT?: number }
    if (w.__NX_BOOTED) {
      // A quick remount is StrictMode in dev; a remount after leaving the page is a return from another page.
      if (Date.now() - (w.__NX_LEFT_AT ?? 0) > 500) window.location.reload()
      return
    }
    w.__NX_BOOTED = true
    void (async () => {
      const { initMotion } = await import('@/lib/landing-motion')
      initMotion(data)
      const { init3d } = await import('@/lib/landing-3d')
      init3d()
    })()
    return () => {
      w.__NX_LEFT_AT = Date.now()
    }
  }, [data])
  return null
}
