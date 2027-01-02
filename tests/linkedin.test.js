import test from 'node:test'
import assert from 'node:assert/strict'
import { checkTokenExpiry, postToLinkedIn, defaultLinkedInApiVersion } from '../src/linkedin.js'
import { createGitHubIssue } from '../src/github.js'

test('checkTokenExpiry classifies token health accurately', () => {
  const now = new Date('2026-12-25T00:00:00Z')
  assert.equal(checkTokenExpiry('2027-02-20T00:00:00Z', now).status, 'ok')
  assert.equal(checkTokenExpiry('2026-12-30T00:00:00Z', now).status, 'expiring_soon')
  assert.equal(checkTokenExpiry('2026-12-20T00:00:00Z', now).status, 'expired')
  assert.equal(checkTokenExpiry('', now).status, 'unknown')
})

test('defaultLinkedInApiVersion returns active previous month YYYYMM and handles January rollover', () => {
  assert.equal(defaultLinkedInApiVersion(new Date('2026-12-25T00:00:00Z')), '202611')
  assert.equal(defaultLinkedInApiVersion(new Date('2027-01-05T00:00:00Z')), '202612')
})

test('postToLinkedIn falls back to previous API version on HTTP 426 NONEXISTENT_VERSION', async () => {
  const seenVersions = []
  const fakeFetch = async (url, init) => {
    const version = init.headers['LinkedIn-Version']
    seenVersions.push(version)
    if (version === '202612') {
      return new Response(
        JSON.stringify({
          status: 426,
          code: 'NONEXISTENT_VERSION',
          message: 'Requested version 20261201 is not active',
        }),
        { status: 426 },
      )
    }
    return new Response('', {
      status: 201,
      headers: { 'x-restli-id': 'urn:li:share:426fallback' },
    })
  }

  const res = await postToLinkedIn({
    text: 'Version fallback test',
    accessToken: 'tok-abc',
    personUrn: 'urn:li:person:XYZ',
    apiVersion: '202612',
    fetchImpl: fakeFetch,
  })

  assert.deepEqual(seenVersions, ['202612', '202611'])
  assert.equal(res.postUrn, 'urn:li:share:426fallback')
  assert.equal(res.apiVersion, '202611')
})

test('postToLinkedIn sends REST posts payload with required LinkedIn headers', async () => {
  let captured = null
  const fakeFetch = async (url, init) => {
    captured = { url, headers: init.headers, body: JSON.parse(init.body) }
    return new Response('', {
      status: 201,
      headers: { 'x-restli-id': 'urn:li:share:123456' },
    })
  }

  const res = await postToLinkedIn({
    text: 'Hello curious builders!',
    accessToken: 'tok-abc',
    personUrn: 'urn:li:person:XYZ',
    apiVersion: '202611',
    fetchImpl: fakeFetch,
  })

  assert.equal(res.postUrn, 'urn:li:share:123456')
  assert.equal(captured.url, 'https://api.linkedin.com/rest/posts')
  assert.equal(captured.headers['X-Restli-Protocol-Version'], '2.0.0')
  assert.equal(captured.headers['LinkedIn-Version'], '202611')
  assert.equal(captured.headers.Authorization, 'Bearer tok-abc')
  assert.equal(captured.body.author, 'urn:li:person:XYZ')
  assert.equal(captured.body.lifecycleState, 'PUBLISHED')
})

test('postToLinkedIn throws TOKEN_EXPIRED on 401 and retries once on 503', async () => {
  const err401 = async () => new Response(JSON.stringify({ message: 'Expired' }), { status: 401 })
  await assert.rejects(
    () =>
      postToLinkedIn({
        text: 'Test',
        accessToken: 'bad',
        personUrn: 'urn:li:person:X',
        fetchImpl: err401,
      }),
    (err) => err.code === 'TOKEN_EXPIRED',
  )

  let attempts = 0
  const flaky503 = async () => {
    attempts += 1
    if (attempts === 1) return new Response('Unavailable', { status: 503 })
    return new Response('', { status: 201, headers: { 'x-restli-id': 'urn:li:share:999' } })
  }
  const ok = await postToLinkedIn({
    text: 'Retry test',
    accessToken: 'good',
    personUrn: 'urn:li:person:X',
    fetchImpl: flaky503,
  })
  assert.equal(attempts, 2)
  assert.equal(ok.postUrn, 'urn:li:share:999')
})

test('createGitHubIssue skips cleanly when missing token/repo and posts when provided', async () => {
  const skipped = await createGitHubIssue({ title: 'T', body: 'B', repo: '', token: '' })
  assert.equal(skipped.skipped, true)

  const fakeFetch = async (url, init) => {
    assert.equal(url, 'https://api.github.com/repos/92-avadh/ai-social-pulse/issues')
    assert.equal(init.headers.Authorization, 'Bearer gh-tok')
    return new Response(JSON.stringify({ html_url: 'https://github.com/92-avadh/ai-social-pulse/issues/1', number: 1 }), { status: 201 })
  }
  const created = await createGitHubIssue({
    title: 'LinkedIn Token Alert',
    body: 'Body',
    labels: ['token-alert'],
    repo: '92-avadh/ai-social-pulse',
    token: 'gh-tok',
    fetchImpl: fakeFetch,
  })
  assert.equal(created.number, 1)
})
