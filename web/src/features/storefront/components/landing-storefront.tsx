/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as published by
the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { buildCheckoutPath } from '@/features/checkout/lib/checkout-path'
import { formatQuotaAsComputePoints } from '@/lib/compute-points'
import { useSystemConfigStore } from '@/stores/system-config-store'

import { getStorefrontCatalog } from '../api'
import {
  formatStorefrontPeriod,
  formatStorefrontPrice,
  formatStorefrontValidity,
  isStorefrontItemPurchasable,
  normalizeStorefrontCatalog,
  storefrontItemsForMount,
} from '../lib/storefront-catalog'
import { readStorefrontMounts } from '../lib/storefront-mounts'
import type { StorefrontCatalogItem, StorefrontMount } from '../types'

function StorefrontAction(props: {
  item: StorefrontCatalogItem
  activeClassName: string
  idleClassName: string
  label?: string
}) {
  const { t } = useTranslation()
  const item = props.item
  const label = props.label ?? item.display_metadata.button_label
  if (isStorefrontItemPurchasable(item)) {
    return (
      <a
        className={props.activeClassName}
        href={buildCheckoutPath(item.product_id)}
        data-payment-product-id={item.product_id}
      >
        {label ?? t('Buy Now')}
      </a>
    )
  }
  return (
    <Button className={props.idleClassName} type='button' disabled>
      {t('Not on sale yet')}
    </Button>
  )
}

function StorefrontProductFacts(props: { item: StorefrontCatalogItem }) {
  const { t } = useTranslation()
  useSystemConfigStore((state) => state.config.currency)
  const item = props.item
  const models = item.model_scope
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  let validity = formatStorefrontValidity(
    item.duration_unit,
    item.duration_value
  )
  if (item.duration_unit === 'custom' && item.custom_seconds) {
    validity = t('{{count}} seconds', { count: item.custom_seconds })
  }
  const resets: Record<string, string> = {
    never: 'No quota reset',
    daily: 'Daily quota reset',
    weekly: 'Weekly quota reset',
    monthly: 'Monthly quota reset',
  }
  let reset = t(
    resets[item.quota_reset_period || 'never'] || 'Custom quota reset'
  )
  if (item.quota_reset_period === 'custom' && item.quota_reset_custom_seconds) {
    reset = t('Quota resets every {{count}} seconds', {
      count: item.quota_reset_custom_seconds,
    })
  }
  return (
    <dl className='pack-facts'>
      <div>
        <dt>{t('Quota')}</dt>
        <dd>
          {item.total_amount === 0
            ? t('Unlimited')
            : formatQuotaAsComputePoints(item.total_amount)}
        </dd>
      </div>
      {validity && (
        <div>
          <dt>{t('Validity')}</dt>
          <dd>{validity}</dd>
        </div>
      )}
      <div>
        <dt>{t('Supported models')}</dt>
        <dd>{models.length ? models.join(' / ') : t('All models')}</dd>
      </div>
      <div>
        <dt>{t('Quota reset')}</dt>
        <dd>{reset}</dd>
      </div>
      <div>
        <dt>{t('Purchase limit')}</dt>
        <dd>
          {item.max_purchase_per_user
            ? t('Up to {{count}} purchases per account', {
                count: item.max_purchase_per_user,
              })
            : t('Unlimited')}
        </dd>
      </div>
    </dl>
  )
}

function StorefrontPlanCard(props: { item: StorefrontCatalogItem }) {
  const item = props.item
  const metadata = item.display_metadata
  return (
    <article
      className={
        metadata.recommended ? 'plan-card plan-card--recommended' : 'plan-card'
      }
    >
      <h3>{item.title}</h3>
      {item.subtitle.trim() ? (
        <p className='card-description'>{item.subtitle}</p>
      ) : null}
      <p className='plan-price'>
        <strong>
          {formatStorefrontPrice(item.price_amount, item.currency)}
        </strong>
        <span>
          {formatStorefrontPeriod(item.duration_unit, item.duration_value)}
        </span>
      </p>
      <StorefrontProductFacts item={item} />
      <StorefrontAction
        item={item}
        activeClassName='purchase-button purchase-button--active'
        idleClassName='purchase-button'
      />
    </article>
  )
}

function StorefrontPackCard(props: { item: StorefrontCatalogItem }) {
  const item = props.item
  const metadata = item.display_metadata
  return (
    <article
      className={
        metadata.featured ? 'pack-card pack-card--featured' : 'pack-card'
      }
    >
      <h3>{item.title}</h3>
      {item.subtitle.trim() ? (
        <p className='card-description'>{item.subtitle}</p>
      ) : null}
      <StorefrontProductFacts item={item} />
      <div className='pack-price'>
        <strong>
          {formatStorefrontPrice(item.price_amount, item.currency)}
        </strong>
        {metadata.reference_price && <s>{metadata.reference_price}</s>}
      </div>
      <StorefrontAction
        item={item}
        activeClassName='purchase-button purchase-button--active'
        idleClassName='purchase-button'
      />
    </article>
  )
}

function extractTierMonogram(item: StorefrontCatalogItem): {
  tier: string
  label: string
  rings: number[]
} {
  const source = `${item.title} ${item.product_id}`.toLowerCase()
  const label = item.display_metadata.image_alt ?? item.title
  if (source.includes('max')) {
    return { tier: 'MAX', label, rings: [30, 50, 70, 90] }
  }
  if (source.includes('pro')) {
    return { tier: 'PRO', label, rings: [34, 56, 80] }
  }
  if (source.includes('lite')) {
    return { tier: 'LITE', label, rings: [38, 66] }
  }
  return {
    tier: 'PACK',
    label,
    rings: [34, 58, 82],
  }
}

function BigfishArtFallback(props: { item: StorefrontCatalogItem }) {
  const { tier, label, rings } = extractTierMonogram(props.item)
  return (
    <div
      className='bigfish-pack-art-fallback'
      role='img'
      aria-label={label}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '12px',
        width: '100%',
        minHeight: '168px',
        padding: '24px 16px',
        borderRadius: '12px',
        backgroundColor: 'var(--muted, #e8e8e8)',
        backgroundImage:
          'radial-gradient(ellipse 80% 60% at 50% 0%, var(--if-signal-glow, rgba(21, 128, 61, 0.055)) 0%, transparent 72%), radial-gradient(circle at 50% 42%, var(--card, #ffffff) 0%, transparent 74%)',
        border: '1px solid var(--border, rgba(0, 0, 0, 0.08))',
        color: 'var(--foreground, #000000)',
        boxSizing: 'border-box',
        overflow: 'hidden',
        isolation: 'isolate',
      }}
    >
      {/* Subtle architectural concentric rings */}
      <svg
        aria-hidden='true'
        viewBox='0 0 240 164'
        preserveAspectRatio='xMidYMid slice'
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
          zIndex: 0,
        }}
      >
        <line
          x1='120'
          y1='6'
          x2='120'
          y2='18'
          stroke='currentColor'
          strokeOpacity='0.12'
          strokeWidth='1'
        />
        <line
          x1='120'
          y1='146'
          x2='120'
          y2='158'
          stroke='currentColor'
          strokeOpacity='0.12'
          strokeWidth='1'
        />
        <line
          x1='20'
          y1='64'
          x2='32'
          y2='64'
          stroke='currentColor'
          strokeOpacity='0.1'
          strokeWidth='1'
        />
        <line
          x1='208'
          y1='64'
          x2='220'
          y2='64'
          stroke='currentColor'
          strokeOpacity='0.1'
          strokeWidth='1'
        />
        {rings.map((radius, index) => (
          <circle
            key={radius}
            cx='120'
            cy='64'
            r={radius}
            fill='none'
            stroke='currentColor'
            strokeWidth='1'
            strokeOpacity={Math.max(0.04, 0.13 - index * 0.028)}
          />
        ))}
      </svg>

      {/* Center hardware medallion */}
      <div
        style={{
          position: 'relative',
          zIndex: 1,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '48px',
          height: '48px',
          borderRadius: '12px',
          background: 'var(--card, #ffffff)',
          border: '1px solid var(--border, rgba(0, 0, 0, 0.08))',
          boxShadow:
            'var(--if-card-shadow, 0 1px 2px rgba(0, 0, 0, 0.03), 0 6px 20px -8px rgba(0, 0, 0, 0.06))',
          color: 'var(--foreground, #000000)',
        }}
      >
        <svg
          width='22'
          height='22'
          viewBox='0 0 24 24'
          fill='none'
          aria-hidden='true'
        >
          <path
            d='M4 12c2.8-3.8 6.4-5.5 10.2-5.5 2.4 0 4.3.7 5.8 2l-2.3 3.5L20 15.5c-1.5 1.3-3.4 2-5.8 2-3.8 0-7.4-1.7-10.2-5.5Z'
            stroke='currentColor'
            strokeWidth='1.75'
            strokeLinejoin='round'
          />
          <circle cx='14.5' cy='10.5' r='1.25' fill='currentColor' />
          <path
            d='M4 12 2 9.5M4 12l-2 2.5'
            stroke='currentColor'
            strokeWidth='1.75'
            strokeLinecap='round'
          />
        </svg>
      </div>

      {/* Hardware-style tier badge & edition subtitle */}
      <div
        style={{
          position: 'relative',
          zIndex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '4px',
          maxWidth: '100%',
        }}
      >
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            padding: '4px 12px',
            borderRadius: '9999px',
            background: 'var(--card, #ffffff)',
            border:
              '1px solid var(--if-signal-border, rgba(21, 128, 61, 0.24))',
            color: 'var(--foreground, #000000)',
            fontSize: '11px',
            fontWeight: 700,
            letterSpacing: '0.14em',
            lineHeight: 1.35,
            fontVariantNumeric: 'tabular-nums',
            boxShadow: '0 1px 2px rgba(0, 0, 0, 0.04)',
          }}
        >
          <span
            aria-hidden='true'
            style={{
              width: '8px',
              height: '8px',
              borderRadius: '9999px',
              background: 'var(--if-signal, #15803d)',
              boxShadow:
                '0 0 0 2px var(--if-signal-soft, rgba(21, 128, 61, 0.1))',
              flexShrink: 0,
            }}
          />
          <span>{tier}</span>
        </span>
        <span
          style={{
            fontSize: '12px',
            fontWeight: 500,
            letterSpacing: '0.01em',
            color: 'var(--muted-foreground, #474747)',
            maxWidth: '100%',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {label}
        </span>
      </div>
    </div>
  )
}

function StorefrontZonePackCard(props: { item: StorefrontCatalogItem }) {
  const { t } = useTranslation()
  const item = props.item
  const metadata = item.display_metadata
  const price = formatStorefrontPrice(item.price_amount, item.currency)
  const [imageFailed, setImageFailed] = useState(false)

  useEffect(() => {
    setImageFailed(false)
  }, [metadata.image])

  return (
    <article className='bigfish-pack-card' data-bigfish-pack={item.product_id}>
      {metadata.image && (
        <div className='bigfish-pack-art'>
          {imageFailed ? (
            <BigfishArtFallback item={item} />
          ) : (
            <img
              src={metadata.image}
              alt={metadata.image_alt ?? item.title}
              width='460'
              height='384'
              loading='lazy'
              decoding='async'
              onError={() => setImageFailed(true)}
            />
          )}
        </div>
      )}
      <h4>{item.title}</h4>
      <p className='bigfish-pack-price'>
        {price}
        <span> / {t('One-time')}</span>
      </p>
      {item.subtitle.trim() ? (
        <p className='card-description'>{item.subtitle}</p>
      ) : null}
      <StorefrontProductFacts item={item} />
      <StorefrontAction
        item={item}
        activeClassName='iflink-button starter-purchase bigfish-purchase'
        idleClassName='iflink-button starter-purchase bigfish-purchase'
        label={
          metadata.button_label ??
          (isStorefrontItemPurchasable(item) ? t('Buy Now') : undefined)
        }
      />
    </article>
  )
}

function storefrontCards(
  mount: StorefrontMount,
  items: StorefrontCatalogItem[]
) {
  const scoped = storefrontItemsForMount(items, mount.kind, mount.zone)
  if (mount.kind === 'plans') {
    return scoped.map((item) => (
      <StorefrontPlanCard key={item.product_id} item={item} />
    ))
  }
  if (mount.kind === 'packs') {
    return scoped.map((item) => (
      <StorefrontPackCard key={item.product_id} item={item} />
    ))
  }
  return scoped.map((item) => (
    <StorefrontZonePackCard key={item.product_id} item={item} />
  ))
}

/**
 * Fills the `data-storefront` mount containers in the custom home HTML with
 * live catalog cards from /api/subscription/public/catalog. Follows the same
 * shadow-DOM portal pattern as LandingModelZones.
 */
export function LandingStorefront(props: {
  containerRef: RefObject<HTMLDivElement | null>
  content: string
}) {
  const { t } = useTranslation()
  const [mounts, setMounts] = useState<StorefrontMount[]>([])

  useEffect(() => {
    const shadow = props.containerRef.current?.querySelector(
      '.custom-home-content'
    )?.shadowRoot
    const next = shadow ? readStorefrontMounts(shadow) : []
    for (const mount of next) mount.element.replaceChildren()
    setMounts(next)
  }, [props.containerRef, props.content])

  const catalog = useQuery({
    queryKey: ['storefront-catalog'],
    queryFn: async () => {
      const response = await getStorefrontCatalog()
      if (!response.success) {
        throw new Error(response.message || 'Storefront catalog unavailable')
      }
      return normalizeStorefrontCatalog(response.data)
    },
    enabled: mounts.length > 0,
    retry: false,
    staleTime: 30_000,
    refetchInterval: 60_000,
  })

  const items = catalog.data ?? []
  return mounts.map((mount, index) => {
    const cards = storefrontCards(mount, items)
    let content: React.ReactNode = cards
    if (catalog.isError) {
      content = (
        <div className='storefront-status' role='alert'>
          <p>{t('Products are temporarily unavailable')}</p>
          <button
            type='button'
            className='iflink-button'
            onClick={() => void catalog.refetch()}
          >
            {t('Retry loading')}
          </button>
        </div>
      )
    } else if (catalog.isPending) {
      content = <p role='status'>{t('Loading...')}</p>
    } else if (cards.length === 0) {
      content = (
        <div className='storefront-status'>
          <a className='iflink-button' href='/pricing'>
            {t('View Pricing')}
          </a>
        </div>
      )
    }
    return createPortal(
      content,
      mount.element,
      `${mount.kind}-${mount.zone ?? ''}-${index}`
    )
  })
}
