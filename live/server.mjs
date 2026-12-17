import { createServer } from 'node:http'
import { attachLive, authorizeWith } from './hub.mjs'
const server = createServer((req, res) => {
  res.writeHead(req.url === '/health' ? 204 : 404)
  res.end()
})
if (!process.env.LIVE_ORIGINS || !process.env.VITE_SUPABASE_URL || !process.env.VITE_SUPABASE_PUBLISHABLE_KEY)
  throw Error('Set LIVE_ORIGINS and Supabase client configuration')
attachLive(server, {
  authorize: authorizeWith(process.env),
  origins: process.env.LIVE_ORIGINS.split(',').map((s) => s.trim()),
})
server.listen(Number(process.env.PORT || 5191), process.env.LIVE_HOST || '127.0.0.1')
