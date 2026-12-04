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
import { useEffect, useState } from 'react'

import { isSvgLogoSrc } from '@/lib/logo-utils'
import { cn } from '@/lib/utils'

interface HeaderLogoProps {
  src: string
  alt?: string
  loading: boolean
  logoLoaded: boolean
  className?: string
}

/**
 * Logo component for header with loading state
 * Shows image only when fully loaded for smooth UX, inverts monochrome SVG
 * logos in dark mode, and falls back to a currentColor IF. mark on load error.
 */
export function HeaderLogo({
  src,
  alt = 'logo',
  loading,
  logoLoaded,
  className,
}: HeaderLogoProps) {
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [src])

  if (failed || !src) {
    return (
      <svg
        viewBox='0 0 32 32'
        fill='none'
        aria-label={alt}
        role='img'
        className={cn('text-foreground h-6 w-6', className)}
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
    <img
      src={src}
      alt={alt}
      onError={() => setFailed(true)}
      className={cn(
        'h-6 w-6 rounded-full transition-opacity duration-200',
        !loading && logoLoaded ? 'opacity-100' : 'opacity-0',
        isSvgLogoSrc(src) && 'dark:invert',
        className
      )}
    />
  )
}
