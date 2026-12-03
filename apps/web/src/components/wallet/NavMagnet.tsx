'use client'

import { useEffect } from 'react'

/**
 * Magnet effect for navbar buttons (X icon, Connect wallet): the same as the "Follow on X" button in the hero, which
 * `landing-motion.ts` drives only on the landing page. Here it applies on every page through data-magnet; fine pointers
 * only, and off when the user chooses reduced motion.
 */
export function NavMagnet() {
  useEffect(() => {
    if (!window.matchMedia('(pointer:fine)').matches || window.matchMedia('(prefers-reduced-motion:reduce)').matches) return
    const cleanups: (() => void)[] = []
    document.querySelectorAll<HTMLElement>('.nav [data-magnet]').forEach((b) => {
      const move = (e: PointerEvent) => {
        const r = b.getBoundingClientRect()
        b.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.22}px,${(e.clientY - r.top - r.height / 2) * 0.32}px)`
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      const leave = () => {
        b.style.transition = 'transform .6s cubic-bezier(.22,1,.36,1)'
        b.style.transform = ''
        timer = setTimeout(() => (b.style.transition = ''), 600)
      }
      b.addEventListener('pointermove', move)
      b.addEventListener('pointerleave', leave)
      cleanups.push(() => {
        b.removeEventListener('pointermove', move)
        b.removeEventListener('pointerleave', leave)
        if (timer) clearTimeout(timer)
        b.style.transform = ''
      })
    })
    return () => cleanups.forEach((c) => c())
  }, [])
  return null
}
