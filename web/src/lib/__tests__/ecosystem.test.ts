/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { describe, expect, test } from 'vitest'

import {
  getEcosystemSites,
  isPreviewEnvironment,
  rewriteHtmlUrlsForEnvironment,
  rewriteUrlForEnvironment,
} from '../ecosystem'

describe('ecosystem URL resolution', () => {
  test('detects preview environment hostnames accurately', () => {
    expect(isPreviewEnvironment('token.iflink.net')).toBe(true)
    expect(isPreviewEnvironment('iflink.net')).toBe(true)
    expect(isPreviewEnvironment('token.dev.w33d.xyz')).toBe(true)
    expect(isPreviewEnvironment('dev.w33d.xyz')).toBe(true)
    expect(isPreviewEnvironment('token.iflink.tech')).toBe(false)
    expect(isPreviewEnvironment('localhost')).toBe(false)
  })

  test('rewrites production IF.Link and SEU.Wiki URLs on iflink.net preview hosts', () => {
    expect(
      rewriteUrlForEnvironment('https://iflink.tech/', 'token.iflink.net')
    ).toBe('https://iflink.net/')
    expect(
      rewriteUrlForEnvironment(
        'https://accounts.iflink.tech/profile',
        'token.iflink.net'
      )
    ).toBe('https://accounts.iflink.net/profile')
    expect(
      rewriteUrlForEnvironment('https://seu.wiki/guide', 'token.iflink.net')
    ).toBe('https://seu.iflink.net/guide')
    expect(
      rewriteUrlForEnvironment('https://forum.seu.wiki/', 'token.iflink.net')
    ).toBe('https://seu-forum.iflink.net/')
    const sites = getEcosystemSites('token.iflink.net')
    expect(sites.find((site) => site.id === 'portal')?.url).toBe('https://iflink.net/')
    expect(sites.find((site) => site.current)?.url).toBe('https://token.iflink.net/')
  })

  test('rewrites production IF.Link and SEU.Wiki URLs on preview hosts', () => {
    expect(
      rewriteUrlForEnvironment('https://iflink.tech/', 'token.dev.w33d.xyz')
    ).toBe('https://dev.w33d.xyz/')
    expect(
      rewriteUrlForEnvironment(
        'https://accounts.iflink.tech/profile',
        'token.dev.w33d.xyz'
      )
    ).toBe('https://accounts.dev.w33d.xyz/profile')
    expect(
      rewriteUrlForEnvironment('https://seu.wiki/guide', 'token.dev.w33d.xyz')
    ).toBe('https://seu.dev.w33d.xyz/guide')
    expect(
      rewriteUrlForEnvironment('https://forum.seu.wiki/', 'token.dev.w33d.xyz')
    ).toBe('https://seu-forum.dev.w33d.xyz/')
  })

  test('preserves production URLs on non-preview hosts', () => {
    expect(
      rewriteUrlForEnvironment('https://iflink.tech/', 'token.iflink.tech')
    ).toBe('https://iflink.tech/')
  })

  test('rewrites HTML href attributes cleanly on preview hosts', () => {
    const html = '<a href="https://iflink.tech/">了解 IF.Link</a>'
    expect(rewriteHtmlUrlsForEnvironment(html, 'token.dev.w33d.xyz')).toBe(
      '<a href="https://dev.w33d.xyz/">了解 IF.Link</a>'
    )
  })

  test('returns 8 env-aware ecosystem sites with 词来 Token highlighted', () => {
    const previewSites = getEcosystemSites('token.dev.w33d.xyz')
    expect(previewSites).toHaveLength(8)
    expect(previewSites.every((site) => !site.url.includes('iflink.tech'))).toBe(
      true
    )
    expect(previewSites.every((site) => !site.url.includes('seu.wiki'))).toBe(
      true
    )
    const current = previewSites.find((site) => site.current)
    expect(current?.name).toBe('词来 Token')
    expect(current?.url).toBe('https://token.dev.w33d.xyz/')

    const prodSites = getEcosystemSites('token.iflink.tech')
    expect(prodSites).toHaveLength(8)
    expect(prodSites.find((site) => site.id === 'portal')?.url).toBe(
      'https://iflink.tech/'
    )
    expect(prodSites.find((site) => site.id === 'wiki')?.url).toBe(
      'https://seu.wiki/'
    )
  })
})
