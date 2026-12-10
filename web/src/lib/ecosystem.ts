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

export interface EcosystemSite {
  id: string
  name: string
  description: string
  url: string
  current?: boolean
}

const PREVIEW_ROOT_DOMAIN = 'dev.w33d.xyz'

export function isPreviewEnvironment(hostname?: string): boolean {
  const host =
    hostname ?? (typeof window !== 'undefined' ? window.location.hostname : '')
  return (
    host === PREVIEW_ROOT_DOMAIN || host.endsWith(`.${PREVIEW_ROOT_DOMAIN}`)
  )
}

export function getPlatformOrigin(hostname?: string): string {
  return isPreviewEnvironment(hostname)
    ? `https://${PREVIEW_ROOT_DOMAIN}`
    : 'https://iflink.tech'
}

/**
 * Rewrites production IF.Link / SEU.Wiki URLs onto the offline preview domain
 * (`*.dev.w33d.xyz`) when running inside the preview ecosystem.
 */
export function rewriteUrlForEnvironment(
  url: string,
  hostname?: string
): string {
  if (!url || !isPreviewEnvironment(hostname)) return url
  try {
    const parsed = new URL(url)
    const targetHost = parsed.hostname.toLowerCase()
    if (targetHost === 'iflink.tech' || targetHost === 'www.iflink.tech') {
      parsed.hostname = PREVIEW_ROOT_DOMAIN
      return parsed.toString()
    }
    if (targetHost.endsWith('.iflink.tech')) {
      const sub = targetHost.slice(0, -'.iflink.tech'.length)
      parsed.hostname = `${sub}.${PREVIEW_ROOT_DOMAIN}`
      return parsed.toString()
    }
    if (targetHost === 'seu.wiki' || targetHost === 'www.seu.wiki') {
      parsed.hostname = `seu.${PREVIEW_ROOT_DOMAIN}`
      return parsed.toString()
    }
    if (targetHost === 'forum.seu.wiki') {
      parsed.hostname = `seu-forum.${PREVIEW_ROOT_DOMAIN}`
      return parsed.toString()
    }
    if (targetHost.endsWith('.seu.wiki')) {
      const sub = targetHost.slice(0, -'.seu.wiki'.length)
      parsed.hostname = `${sub}.${PREVIEW_ROOT_DOMAIN}`
      return parsed.toString()
    }
  } catch {
    // Non-absolute or malformed URLs are left untouched.
  }
  return url
}

/**
 * Rewrites `href` attributes pointing to production IF.Link / SEU.Wiki domains
 * inside sanitized HTML fragments when running on `*.dev.w33d.xyz`.
 */
export function rewriteHtmlUrlsForEnvironment(
  html: string,
  hostname?: string
): string {
  if (!html || !isPreviewEnvironment(hostname)) return html
  return html.replaceAll(
    /(\bhref\s*=\s*)(["'])(https?:\/\/[^"']+)\2/gi,
    (_match, prefix: string, quote: string, href: string) =>
      `${prefix}${quote}${rewriteUrlForEnvironment(href, hostname)}${quote}`
  )
}

interface RawEcosystemSite {
  id: string
  name: string
  description: string
  prodUrl: string
  previewUrl: string
  current?: boolean
}

const DEFAULT_ECOSYSTEM_SITES: readonly RawEcosystemSite[] = [
  {
    id: 'portal',
    name: 'IF.Link 官网',
    description: '生态主页与品牌动态',
    prodUrl: 'https://iflink.tech/',
    previewUrl: 'https://dev.w33d.xyz/',
  },
  {
    id: 'forum',
    name: 'IF.Base 社区',
    description: '讨论分享与组队广场',
    prodUrl: 'https://forum.iflink.tech/',
    previewUrl: 'https://forum.dev.w33d.xyz/',
  },
  {
    id: 'accounts',
    name: '统一账号',
    description: '一账通行与个人主页',
    prodUrl: 'https://accounts.iflink.tech/',
    previewUrl: 'https://accounts.dev.w33d.xyz/',
  },
  {
    id: 'wiki',
    name: 'SEU Wiki',
    description: '东大校园信息广场',
    prodUrl: 'https://seu.wiki/',
    previewUrl: 'https://seu.dev.w33d.xyz/',
  },
  {
    id: 'seu-forum',
    name: 'SEU 经验论坛',
    description: '课程、科研与校园经验',
    prodUrl: 'https://forum.seu.wiki/',
    previewUrl: 'https://seu-forum.dev.w33d.xyz/',
  },
  {
    id: 'futuremap',
    name: 'FutureMap',
    description: '学院路径与成长地图',
    prodUrl: 'https://futuremap.seu.wiki/',
    previewUrl: 'https://futuremap.dev.w33d.xyz/',
  },
  {
    id: 'token',
    name: '词来 Token',
    description: '统一模型 API 网关',
    prodUrl: 'https://token.iflink.tech/',
    previewUrl: 'https://token.dev.w33d.xyz/',
    current: true,
  },
  {
    id: 'lobby',
    name: 'IF.Platform',
    description: '开发者控制台与导航',
    prodUrl: 'https://lobby.iflink.tech/',
    previewUrl: 'https://lobby.dev.w33d.xyz/',
  },
]

export function getEcosystemSites(hostname?: string): EcosystemSite[] {
  const preview = isPreviewEnvironment(hostname)
  return DEFAULT_ECOSYSTEM_SITES.map((site) => ({
    id: site.id,
    name: site.name,
    description: site.description,
    url: preview ? site.previewUrl : site.prodUrl,
    current: site.current,
  }))
}

function isTokenSite(id: string, name: string, url: string): boolean {
  const lowerId = id.toLowerCase()
  const lowerUrl = url.toLowerCase()
  return (
    lowerId.includes('token') ||
    lowerId.includes('cilai') ||
    name.includes('词来') ||
    lowerUrl.includes('//token.')
  )
}

function extractSiteList(payload: unknown): unknown[] | null {
  if (Array.isArray(payload)) return payload
  if (typeof payload !== 'object' || payload === null) return null
  const record = payload as { sites?: unknown; data?: unknown }
  if (Array.isArray(record.sites)) return record.sites
  if (Array.isArray(record.data)) return record.data
  return null
}

function pickString(
  record: Record<string, unknown>,
  primary: string,
  secondary: string
): string {
  const first = record[primary]
  if (typeof first === 'string' && first.trim()) return first
  const second = record[secondary]
  if (typeof second === 'string' && second.trim()) return second
  return ''
}

export async function fetchEcosystemSites(
  hostname?: string,
  signal?: AbortSignal
): Promise<EcosystemSite[]> {
  const fallback = getEcosystemSites(hostname)
  if (typeof fetch !== 'function') return fallback
  try {
    const response = await fetch(
      `${getPlatformOrigin(hostname)}/api/public/sites`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      }
    )
    if (!response.ok) return fallback
    const payload: unknown = await response.json()
    const rawList = extractSiteList(payload)

    if (!rawList || rawList.length === 0) return fallback

    const parsed: EcosystemSite[] = []
    for (const entry of rawList) {
      if (typeof entry !== 'object' || entry === null) continue
      const record = entry as Record<string, unknown>
      const rawUrl = pickString(record, 'url', 'href')
      const name = pickString(record, 'name', 'title')
      if (!rawUrl || !name) continue
      const id =
        pickString(record, 'id', 'slug') ||
        name.toLowerCase().replaceAll(/\s+/g, '-')
      const description = pickString(record, 'description', 'summary')
      const resolvedUrl = rewriteUrlForEnvironment(rawUrl, hostname)
      parsed.push({
        id,
        name,
        description,
        url: resolvedUrl,
        current: isTokenSite(id, name, resolvedUrl),
      })
    }

    return parsed.length > 0 ? parsed : fallback
  } catch {
    return fallback
  }
}
