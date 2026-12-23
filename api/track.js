// Vercel serverless function — asks DHL for the status of the document envelopes.
//   GET   the morning run (vercel.json "crons"). Vercel sends CRON_SECRET with it.
//   POST  { id } one number, right after ops saves it. Caller must be ops or admin.
// It runs in several hours of the morning: each run takes the numbers not checked
// yet today, so what failed or did not fit in one run is picked up by the next.
// DHL allows 250 checks a day and one every 5 seconds.
import { verifyUser, userIsOps, callDb } from './_auth.js'
import { askDhl } from './_dhl.js'

export const config = { maxDuration: 60 }
const GAP_MS = 5200
const BUDGET_MS = 40000     // the last check may start here and still finish within 60 s

const wait = ms => new Promise(r => setTimeout(r, ms))

export default async function handler(req, res) {
  const secret = process.env.CRON_SECRET, dhlKey = process.env.DHL_API_KEY
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  let only = null
  if (req.method === 'GET') {
    if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'Not allowed' })
  } else {
    const user = await verifyUser(req)
    if (!user) return res.status(401).json({ error: 'Sign in required' })
    if (!(await userIsOps(req))) return res.status(403).json({ error: 'Only operations can check a number' })
    only = String(req.body?.id || '')
    if (!/^[0-9a-f-]{36}$/i.test(only)) return res.status(400).json({ error: 'Invalid request' })
  }
  if (!secret || !dhlKey) return res.status(503).json({ error: 'The DHL check is not switched on yet.' })

  const started = Date.now()
  let checked = 0, failed = 0
  try {
    for (;;) {
      const [next] = await callDb('ops_tracking_next', { p_secret: secret, p_id: only }) || []
      if (!next) break
      const answer = await askDhl(next.number, dhlKey)
      const { stop, ...result } = answer
      await callDb('ops_tracking_store', { p_secret: secret, p_id: next.id, p_number: next.number, p_result: result })
      if (result.error) { failed++; console.warn('track:', result.error) } else checked++
      if (only || stop || Date.now() - started + GAP_MS > BUDGET_MS) break
      await wait(GAP_MS)
    }
    return res.status(200).json({ checked, failed })
  } catch (e) {
    console.error('track: failed', String(e))
    return res.status(502).json({ error: 'The check could not be saved.' })
  }
}
