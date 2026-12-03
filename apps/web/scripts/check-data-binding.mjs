// Run in: ROOT/apps/web. A server with FIXTURE_PROOF=populated must be running at WEB_URL (default :3001).
// Checks that API data (populated fixture) reaches the commit hash and the win rate gauge.
import { chromium } from 'playwright'

const URL_ = process.env.WEB_URL ?? 'http://localhost:3001'
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'msedge', args: ['--disable-webgl', '--disable-3d-apis'] })
const page = await (await browser.newContext({ reducedMotion: 'reduce' })).newPage()
await page.goto(URL_, { waitUntil: 'networkidle' })
await page.evaluate(() => document.querySelector('#proof').scrollIntoView())
await page.waitForTimeout(2500)

const r = await page.evaluate(() => ({
  hash: document.getElementById('exHash').textContent.replace(/\s+/g, ''),
  gaugeOffset: document.getElementById('gArc').style.strokeDashoffset,
  gaugeText: document.getElementById('gArc').closest('.card').querySelector('p').textContent,
}))
await browser.close()

const expect = {
  hash: '0xb3608905953b23622917d8bc13fb273ee8d23838793deb6f603b25188fe28848',
  gaugeOffset: '0.375',
}
let bad = 0
for (const [k, v] of Object.entries(expect)) {
  const ok = String(r[k]) === String(v)
  if (!ok) bad++
  console.log(`${ok ? 'OK  ' : 'DIFF'} ${k}: ${r[k]}`)
}
const textOk = r.gaugeText.includes('62.5%') && r.gaugeText.includes('+4.12%') && r.gaugeText.includes('8 scored')
if (!textOk) bad++
console.log(`${textOk ? 'OK  ' : 'DIFF'} gaugeText: ${r.gaugeText}`)
process.exit(bad ? 1 : 0)
