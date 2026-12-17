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
export const THEME_STORAGE_KEYS = {
  mode: 'newapi:theme:v1:mode',
  preset: 'newapi:theme:v1:preset',
  font: 'newapi:theme:v1:font',
  radius: 'newapi:theme:v1:radius',
  scale: 'newapi:theme:v1:scale',
  contentLayout: 'newapi:theme:v1:content-layout',
} as const

export const SHARED_THEME_COOKIE_NAME = 'iflink_theme'

export function getSharedThemeCookieDomain(hostname?: string): string | null {
  const host = (
    hostname ??
    (typeof window !== 'undefined' ? window.location.hostname : '')
  ).toLowerCase()
  if (host === 'dev.iflink.tech' || host.endsWith('.dev.iflink.tech')) {
    return '.dev.iflink.tech'
  }
  if (host === 'iflink.net' || host.endsWith('.iflink.net')) {
    return '.iflink.net'
  }
  if (host === 'dev.w33d.xyz' || host.endsWith('.dev.w33d.xyz')) {
    return '.dev.w33d.xyz'
  }
  if (host === 'iflink.tech' || host.endsWith('.iflink.tech')) {
    return '.iflink.tech'
  }
  if (host === 'seu.wiki' || host.endsWith('.seu.wiki')) {
    return '.seu.wiki'
  }
  return null
}

export function readSharedThemeCookie<T extends string>(
  allowed: ReadonlySet<T>
): T | null {
  if (typeof document === 'undefined') return null
  try {
    const match = document.cookie.match(/(?:^|;\s*)iflink_theme=([^;]+)/)
    if (!match) return null
    const value = decodeURIComponent(match[1]).trim()
    return allowed.has(value as T) ? (value as T) : null
  } catch {
    return null
  }
}

export function writeSharedThemeCookie(
  value: string | null,
  hostname?: string
): void {
  if (typeof document === 'undefined') return
  const domain = getSharedThemeCookieDomain(hostname)
  if (!domain) return
  try {
    const secure =
      typeof window !== 'undefined' && window.location.protocol === 'https:'
        ? '; Secure'
        : ''
    if (value === null) {
      document.cookie = `${SHARED_THEME_COOKIE_NAME}=; Path=/; Domain=${domain}; Max-Age=0; SameSite=Lax${secure}`
    } else {
      document.cookie = `${SHARED_THEME_COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; Domain=${domain}; Max-Age=31536000; SameSite=Lax${secure}`
    }
  } catch {
    // Ignore cookie errors when cookies are restricted.
  }
}

export function readThemePreference<T extends string>(
  key: string,
  allowed: ReadonlySet<T>,
  fallback: T
): T {
  if (typeof window === 'undefined') return fallback

  try {
    // Legacy cookies are shared across ports, so importing them would restore
    // preferences that may belong to another local instance.
    const value = window.localStorage.getItem(key)
    return value && allowed.has(value as T) ? (value as T) : fallback
  } catch {
    return fallback
  }
}

export function writeThemePreference(key: string, value: string | null): void {
  if (typeof window === 'undefined') return

  try {
    if (value === null) {
      window.localStorage.removeItem(key)
    } else {
      window.localStorage.setItem(key, value)
    }
  } catch {
    // Keep theme controls usable when storage is blocked or full.
  }
}
