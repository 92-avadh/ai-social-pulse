/**
 * One-command local LinkedIn OAuth helper (run every ~60 days when renewing token).
 *
 * Usage:
 *   LINKEDIN_CLIENT_ID=... LINKEDIN_CLIENT_SECRET=... npm run linkedin:token
 *
 * Requires redirect URL registered in your LinkedIn Developer App:
 *   http://localhost:3456/callback
 * And Products enabled:
 *   1. Share on LinkedIn
 *   2. Sign In with LinkedIn using OpenID Connect
 */
import http from 'node:http'
import crypto from 'node:crypto'

const PORT = 3456
const REDIRECT_URI = `http://localhost:${PORT}/callback`
const CLIENT_ID = (process.env.LINKEDIN_CLIENT_ID || '').trim()
const CLIENT_SECRET = (process.env.LINKEDIN_CLIENT_SECRET || '').trim()

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error('Set LINKEDIN_CLIENT_ID and LINKEDIN_CLIENT_SECRET in your shell first.')
  process.exit(1)
}

const state = crypto.randomBytes(16).toString('hex')
const scopes = encodeURIComponent('openid profile w_member_social')
const authUrl =
  `https://www.linkedin.com/oauth/v2/authorization` +
  `?response_type=code&client_id=${encodeURIComponent(CLIENT_ID)}` +
  `&redirect_uri=${encodeURIComponent(REDIRECT_URI)}` +
  `&state=${state}&scope=${scopes}`

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`)
  if (url.pathname !== '/callback') {
    res.writeHead(404)
    res.end('Not found')
    return
  }

  const returnedState = url.searchParams.get('state')
  const code = url.searchParams.get('code')
  const err = url.searchParams.get('error')

  if (err) {
    res.writeHead(400)
    res.end(`LinkedIn auth error: ${err}`)
    server.close()
    process.exit(1)
  }

  if (!code || returnedState !== state) {
    res.writeHead(400)
    res.end('Invalid OAuth state or missing code.')
    server.close()
    process.exit(1)
  }

  try {
    const tokenRes = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
      }),
    })
    const tokenData = await tokenRes.json()
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(`Token exchange failed: ${JSON.stringify(tokenData)}`)
    }

    const userRes = await fetch('https://api.linkedin.com/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    })
    const userData = await userRes.json()
    if (!userRes.ok || !userData.sub) {
      throw new Error(`userinfo failed: ${JSON.stringify(userData)}`)
    }

    const expiresAt = new Date(Date.now() + Number(tokenData.expires_in || 5184000) * 1000).toISOString()
    console.log('\n=== Copy these directly into GitHub Actions Secrets ===')
    console.log(`LINKEDIN_ACCESS_TOKEN=${tokenData.access_token}`)
    console.log(`LINKEDIN_PERSON_URN=urn:li:person:${userData.sub}`)
    console.log(`LINKEDIN_TOKEN_EXPIRES_AT=${expiresAt}`)
    console.log('========================================================\n')
    console.log('Tip: Never commit these values or paste them into chat.')

    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end('<h2>Done! Copy the secrets from your terminal and close this tab.</h2>')
  } catch (e) {
    console.error(e.message)
    res.writeHead(500)
    res.end('Token exchange failed. Check terminal output.')
  } finally {
    server.close()
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log('\nOpen this URL in your browser to authorize LinkedIn:')
  console.log(authUrl)
  console.log(`\nWaiting on ${REDIRECT_URI} ...`)
})
