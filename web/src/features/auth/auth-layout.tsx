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
import { Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ThemeSwitch } from '@/components/theme-switch'
import { Skeleton } from '@/components/ui/skeleton'
import { useSystemConfig } from '@/hooks/use-system-config'
import { isSvgLogoSrc } from '@/lib/logo-utils'
import { cn } from '@/lib/utils'

type AuthLayoutProps = {
  children: React.ReactNode
}

export function AuthLayout({ children }: AuthLayoutProps) {
  const { t } = useTranslation()
  const { systemName, logo, loading } = useSystemConfig()
  const [logoFailed, setLogoFailed] = useState(false)

  useEffect(() => {
    setLogoFailed(false)
  }, [logo])

  let logoNode: React.ReactNode = (
    <img
      src={logo}
      alt={t('Logo')}
      onError={() => setLogoFailed(true)}
      className={cn(
        'h-8 w-8 rounded-lg object-contain',
        isSvgLogoSrc(logo) && 'dark:invert'
      )}
    />
  )
  if (loading) {
    logoNode = <Skeleton className='absolute inset-0 rounded-lg' />
  } else if (logoFailed || !logo) {
    logoNode = (
      <svg
        viewBox='0 0 32 32'
        fill='none'
        aria-label={t('Logo')}
        role='img'
        className='text-foreground h-8 w-8'
      >
        <text
          x='16'
          y='22'
          textAnchor='middle'
          fill='currentColor'
          fontSize='17'
          fontWeight='800'
          letterSpacing='-0.04em'
          fontFamily='Figtree, -apple-system, BlinkMacSystemFont, sans-serif'
        >
          IF.
        </text>
      </svg>
    )
  }

  return (
    <div className='bg-background text-foreground relative flex min-h-svh flex-col overflow-hidden'>
      {/* Faint architectural dot-grid and restrained ambient light */}
      <div
        aria-hidden='true'
        className='pointer-events-none absolute inset-0 overflow-hidden'
      >
        <div
          className='absolute inset-0'
          style={{
            backgroundImage:
              'radial-gradient(ellipse 64% 46% at 50% -6%, var(--if-signal-glow, rgba(21, 128, 61, 0.055)) 0%, transparent 72%), radial-gradient(color-mix(in srgb, var(--foreground) 7.5%, transparent) 1px, transparent 1px)',
            backgroundSize: '100% 100%, 24px 24px',
            backgroundPosition: '0 0, -1px -1px',
            maskImage:
              'radial-gradient(ellipse 82% 76% at 50% 38%, black 38%, transparent 100%)',
            WebkitMaskImage:
              'radial-gradient(ellipse 82% 76% at 50% 38%, black 38%, transparent 100%)',
          }}
        />
      </div>

      <header className='relative z-10 flex items-center justify-between px-4 py-4 sm:px-8 sm:py-6'>
        <Link
          to='/'
          className='text-foreground flex items-center gap-2.5 transition-opacity hover:opacity-80'
        >
          <div className='relative flex h-8 w-8 items-center justify-center'>
            {logoNode}
          </div>
          {loading ? (
            <Skeleton className='h-6 w-24' />
          ) : (
            <h1 className='text-foreground text-lg font-semibold tracking-tight'>
              {systemName}
            </h1>
          )}
        </Link>
        <ThemeSwitch />
      </header>
      <div className='relative z-10 container flex flex-1 items-center justify-center pb-12'>
        <div
          className='bg-card text-card-foreground border-border relative mx-auto flex w-full max-w-[440px] flex-col justify-center overflow-hidden rounded-2xl border p-6 sm:p-8'
          style={{
            boxShadow:
              'var(--if-card-shadow, 0 1px 2px rgba(0, 0, 0, 0.03), 0 6px 20px -8px rgba(0, 0, 0, 0.06))',
          }}
        >
          <div
            aria-hidden='true'
            className='pointer-events-none absolute inset-x-8 top-0 h-px'
            style={{
              background:
                'linear-gradient(90deg, transparent, var(--if-signal-border, rgba(21, 128, 61, 0.24)), transparent)',
            }}
          />
          {children}
        </div>
      </div>
    </div>
  )
}
