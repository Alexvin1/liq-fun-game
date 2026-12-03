import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { IncomingMessage } from 'node:http'
import { fromCloudflare, ipOf } from '../server/limits.ts'

// A request as Caddy hands it to the relay: X-Forwarded-For holds the peer
// Caddy saw (it replaces whatever the client sent), CF-Connecting-IP is passed
// through untouched.
const req = (peer: string, cf?: string) =>
  ({
    headers: { 'x-forwarded-for': peer, ...(cf === undefined ? {} : { 'cf-connecting-ip': cf }) },
    socket: { remoteAddress: '127.0.0.1' },
  }) as unknown as IncomingMessage

test('Cloudflare ranges are recognised, v4 and v6, and nothing else is', () => {
  assert.equal(fromCloudflare('104.16.0.1'), true)
  assert.equal(fromCloudflare('104.23.255.255'), true) // last of 104.16.0.0/13
  assert.equal(fromCloudflare('104.24.0.0'), true) // first of 104.24.0.0/14
  assert.equal(fromCloudflare('104.28.0.0'), false) // just past it
  assert.equal(fromCloudflare('162.159.1.2'), true)
  assert.equal(fromCloudflare('::ffff:172.70.1.1'), true)
  assert.equal(fromCloudflare('2606:4700:3030::ac43:d564'), true)
  assert.equal(fromCloudflare('2a06:98c7::1'), true) // inside the /29
  assert.equal(fromCloudflare('2a06:98d0::1'), false)
  assert.equal(fromCloudflare('64.253.89.234'), false)
  assert.equal(fromCloudflare('127.0.0.1'), false)
  assert.equal(fromCloudflare('not an ip'), false)
})

test('behind Cloudflare the player is CF-Connecting-IP', () => {
  assert.equal(ipOf(req('172.71.10.4', '64.253.89.234')), '64.253.89.234')
  assert.equal(ipOf(req('2a06:98c0::5', '2001:db8::7')), '2001:db8::7')
})

test('a CF-Connecting-IP from anywhere else is ignored, so it cannot be spoofed', () => {
  // The exact probe run against the box: a direct client naming another IP.
  assert.equal(ipOf(req('64.253.89.234', '7.7.7.7')), '64.253.89.234')
})

test('a Cloudflare peer with no usable header is the peer itself', () => {
  assert.equal(ipOf(req('172.71.10.4')), '172.71.10.4')
  assert.equal(ipOf(req('172.71.10.4', 'junk')), '172.71.10.4')
})

test('with no proxy at all the socket address is used', () => {
  const r = { headers: {}, socket: { remoteAddress: '127.0.0.1' } } as unknown as IncomingMessage
  assert.equal(ipOf(r), '127.0.0.1')
})
