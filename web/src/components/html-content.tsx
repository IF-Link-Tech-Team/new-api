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
import DOMPurify, { type Config } from 'dompurify'
import { useEffect, useMemo, useRef } from 'react'

import {
  rewriteHtmlUrlsForEnvironment,
  rewriteUrlForEnvironment,
} from '@/lib/ecosystem'
import { cn } from '@/lib/utils'

export type HtmlContentVariant = 'inline' | 'isolated'

interface HtmlContentProps {
  content: string
  className?: string
  variant?: HtmlContentVariant
  onClick?: React.MouseEventHandler<HTMLDivElement>
}

const isolatedContentSandbox =
  'allow-forms allow-popups allow-popups-to-escape-sandbox allow-presentation'

const isolatedContentBaseStyles = `
<style>
  :host {
    display: block;
    width: 100%;
    color: inherit;
    font: inherit;
  }

  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }

  img,
  video,
  iframe {
    max-width: 100%;
  }

  iframe {
    border: 0;
  }
</style>
`

/**
 * Neutralizes legacy cobalt-blue and dark-navy storefront styling inside the
 * isolated custom-home Shadow DOM so hero meters, beta badges, recommended plan
 * borders, and BigFish banners conform to Meta Astryx Neutral surfaces with
 * restrained IF.Link Signal accents and layered elevation.
 */
const customHomeAstryxOverrideStyles = `
<style data-astryx-storefront-override>
  h1,
  h2,
  h3,
  h4,
  .hero-title,
  .section-title {
    text-wrap: balance;
  }

  p,
  li,
  [role='status'],
  [role='alert'],
  .card-description {
    max-width: 65ch;
  }

  em,
  i {
    font-style: normal;
    font-weight: 600;
  }

  u,
  ins {
    text-decoration: none;
    font-weight: 600;
  }

  a:not(.purchase-button):not(.iflink-button):not(.model-card) {
    text-decoration: underline;
    text-underline-offset: 4px;
  }

  .purchase-button,
  .iflink-button,
  .model-card {
    text-decoration: none;
  }

  :where(a, button, input, select, textarea, [tabindex]):focus-visible {
    outline: 2px solid var(--if-signal, #15803d) !important;
    outline-offset: 2px !important;
  }

  .plan-price,
  .plan-price strong,
  .plan-price span,
  .pack-price,
  .pack-price strong,
  .pack-price s,
  .bigfish-pack-price,
  .bigfish-pack-price span,
  .pack-facts dd,
  .metric,
  .metric-value,
  .stat,
  .stat-value,
  .quota-value,
  .price,
  [class*='price'],
  [class*='metric'],
  [class*='stat'],
  [class*='quota'],
  [class*='meter'] {
    font-variant-numeric: tabular-nums;
  }

  .hero,
  .hero-section,
  .hero-shell,
  .hero-container,
  .landing-hero,
  .storefront-hero,
  .iflink-hero,
  [data-section='hero'] {
    background-image:
      radial-gradient(
        ellipse 72% 58% at 50% -8%,
        var(--if-signal-glow, rgba(21, 128, 61, 0.055)) 0%,
        transparent 72%
      ),
      radial-gradient(
        color-mix(in srgb, var(--foreground, #000000) 8%, transparent) 1px,
        transparent 1px
      ) !important;
    background-size:
      100% 100%,
      24px 24px !important;
    background-position:
      0 0,
      -1px -1px !important;
  }

  .badge,
  .badge--accent,
  .badge--info,
  .badge--blue,
  .badge--primary,
  .hero-badge,
  .status-badge,
  .eyebrow,
  .hero-pill,
  .status-pill,
  [class*='beta-badge'],
  [class*='beta-pill'] {
    background: var(--secondary, #e8e8e8) !important;
    color: var(--foreground, #000000) !important;
    border: 1px solid var(--border, rgba(0, 0, 0, 0.12)) !important;
    box-shadow: none !important;
  }

  .hero-badge,
  .status-badge,
  .eyebrow,
  .hero-pill,
  .status-pill,
  [class*='beta-badge'],
  [class*='beta-pill'] {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    background: var(--card, #ffffff) !important;
    border-color: var(--if-signal-border, rgba(21, 128, 61, 0.24)) !important;
  }

  .hero-badge::before,
  .status-badge::before,
  .eyebrow::before,
  .hero-pill::before,
  .status-pill::before,
  [class*='beta-badge']::before,
  [class*='beta-pill']::before {
    content: '';
    width: 8px;
    height: 8px;
    border-radius: 9999px;
    flex-shrink: 0;
    background: var(--if-signal, #15803d);
    box-shadow: 0 0 0 2px var(--if-signal-soft, rgba(21, 128, 61, 0.1));
  }

  .plan-card,
  .pack-card,
  .bigfish-pack-card,
  .starter-card,
  .pricing-card,
  .offer-card,
  .tier-card,
  .model-card,
  [class*='starter-card'] {
    box-shadow: var(
      --if-card-shadow,
      0 1px 2px rgba(0, 0, 0, 0.03),
      0 6px 20px -8px rgba(0, 0, 0, 0.06)
    ) !important;
    transition:
      transform 200ms cubic-bezier(0.22, 1, 0.36, 1),
      opacity 200ms ease !important;
  }

  @media (hover: hover) and (prefers-reduced-motion: no-preference) {
    .plan-card:hover,
    .pack-card:hover,
    .bigfish-pack-card:hover,
    .starter-card:hover,
    .pricing-card:hover,
    .offer-card:hover,
    .tier-card:hover,
    .model-card:hover,
    [class*='starter-card']:hover {
      transform: translateY(-2px);
    }
  }

  .plan-card--recommended,
  .pack-card--featured {
    border-width: 2px !important;
    border-color: var(--if-signal-border, rgba(21, 128, 61, 0.24)) !important;
    box-shadow:
      inset 0 4px 0 var(--if-signal, #15803d),
      var(
        --if-card-shadow,
        0 1px 2px rgba(0, 0, 0, 0.03),
        0 6px 20px -8px rgba(0, 0, 0, 0.06)
      ) !important;
  }

  .plan-card--recommended .badge,
  .plan-card--recommended .badge--accent,
  .pack-card--featured .badge,
  .pack-card--featured .badge--accent {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    background: var(--if-signal-soft, rgba(21, 128, 61, 0.1)) !important;
    color: var(--foreground, #000000) !important;
    border-color: var(--if-signal-border, rgba(21, 128, 61, 0.24)) !important;
  }

  .plan-card--recommended .badge::before,
  .plan-card--recommended .badge--accent::before,
  .pack-card--featured .badge::before,
  .pack-card--featured .badge--accent::before {
    content: '';
    width: 8px;
    height: 8px;
    border-radius: 9999px;
    flex-shrink: 0;
    background: var(--if-signal, #15803d);
  }

  .purchase-button,
  .iflink-button,
  .model-card,
  a[data-payment-product-id],
  button {
    min-height: 44px;
    transition:
      transform 160ms ease,
      opacity 160ms ease !important;
  }

  .purchase-button--active,
  .iflink-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 8px 16px;
    background: var(--primary, #1b1b1b) !important;
    color: var(--primary-foreground, #ffffff) !important;
    border-color: var(--primary, #1b1b1b) !important;
  }

  .purchase-button--active:hover,
  .iflink-button:hover {
    opacity: 0.9;
  }

  @media (prefers-reduced-motion: no-preference) {
    .purchase-button:not(:disabled):active,
    .iflink-button:not(:disabled):active,
    button:not(:disabled):active,
    a[data-payment-product-id]:active,
    .model-card:active {
      transform: scale(0.96);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01ms !important;
    }
  }

  .storefront-status {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 12px;
    max-width: 65ch;
  }

  .bigfish-pack-art {
    overflow: hidden;
    border-radius: 12px;
  }

  .bigfish-banner,
  .bigfish-hero,
  .bigfish-zone-banner,
  .deepseek-banner,
  [class*='bigfish-banner'],
  [class*='deepseek-banner'] {
    background: var(--card, #ffffff) !important;
    background-image: none !important;
    color: var(--card-foreground, #000000) !important;
    border: 1px solid var(--border, rgba(0, 0, 0, 0.08)) !important;
    box-shadow: var(
      --if-card-shadow,
      0 1px 2px rgba(0, 0, 0, 0.03),
      0 6px 20px -8px rgba(0, 0, 0, 0.06)
    ) !important;
  }

  .bigfish-banner :is(h1, h2, h3, h4, strong),
  .bigfish-hero :is(h1, h2, h3, h4, strong),
  .bigfish-zone-banner :is(h1, h2, h3, h4, strong),
  .deepseek-banner :is(h1, h2, h3, h4, strong),
  [class*='bigfish-banner'] :is(h1, h2, h3, h4, strong),
  [class*='deepseek-banner'] :is(h1, h2, h3, h4, strong) {
    color: var(--card-foreground, #000000) !important;
  }

  .bigfish-banner :is(p, small, li),
  .bigfish-hero :is(p, small, li),
  .bigfish-zone-banner :is(p, small, li),
  .deepseek-banner :is(p, small, li),
  [class*='bigfish-banner'] :is(p, small, li),
  [class*='deepseek-banner'] :is(p, small, li) {
    color: var(--muted-foreground, #474747) !important;
  }

  progress::-webkit-progress-bar {
    background: var(--muted, #e8e8e8) !important;
  }

  progress::-webkit-progress-value {
    background: var(--primary, #1b1b1b) !important;
  }

  progress::-moz-progress-bar {
    background: var(--primary, #1b1b1b) !important;
  }
</style>
`

function harmonizeCustomHomeCss(css: string): string {
  return css
    .replaceAll(
      /#(?:0074e2|1677ff|2563eb|3b82f6|1d4ed8|0969da|0284c7|0066ff|0052cc|4f46e5|6366f1|38bdf8|60a5fa)\b/gi,
      'var(--primary, #1b1b1b)'
    )
    .replaceAll(
      /#(?:eff6ff|dbeafe|e0f2fe|f0f7ff|eef2ff|e0e7ff)\b/gi,
      'var(--secondary, #e8e8e8)'
    )
    .replaceAll(
      /#(?:0f172a|1e293b|172554|1e3a8a|0b1220|0c192c|0a192f|102a43|111827)\b/gi,
      '#1b1b1b'
    )
    .replaceAll(
      /rgba?\(\s*(?:0\s*,\s*116\s*,\s*226|22\s*,\s*119\s*,\s*255|37\s*,\s*99\s*,\s*235|59\s*,\s*130\s*,\s*246|99\s*,\s*102\s*,\s*241)\s*(?:,\s*([0-9.]+)\s*)?\)/gi,
      (_match, alpha?: string) =>
        alpha
          ? `color-mix(in srgb, var(--foreground, #000000) ${Math.round(Number(alpha) * 100)}%, transparent)`
          : 'var(--primary, #1b1b1b)'
    )
}

const isolatedSanitizeOptions = {
  ADD_ATTR: [
    'allowfullscreen',
    'autoplay',
    'class',
    'controls',
    'default',
    'id',
    'kind',
    'label',
    'loading',
    'loop',
    'muted',
    'playsinline',
    'poster',
    'preload',
    'referrerpolicy',
    'rel',
    'srclang',
    'style',
    'target',
  ],
  ADD_TAGS: ['audio', 'iframe', 'picture', 'source', 'style', 'track', 'video'],
  FORBID_ATTR: ['srcdoc'],
  FORBID_TAGS: ['base', 'embed', 'link', 'meta', 'object', 'script'],
  FORCE_BODY: true,
} satisfies Config

function hardenIsolatedHtml(
  html: string,
  harmonizeStorefront: boolean
): string {
  if (typeof document === 'undefined') {
    return rewriteHtmlUrlsForEnvironment(html)
  }

  const template = document.createElement('template')
  template.innerHTML = html

  template.content.querySelectorAll('a[href]').forEach((link) => {
    const href = link.getAttribute('href')
    if (href) {
      const resolved = rewriteUrlForEnvironment(href)
      if (resolved !== href) {
        link.setAttribute('href', resolved)
      }
    }
  })

  template.content.querySelectorAll('a[target="_blank"]').forEach((link) => {
    const rel = new Set(
      link.getAttribute('rel')?.split(/\s+/).filter(Boolean) ?? []
    )

    rel.add('noopener')
    rel.add('noreferrer')
    link.setAttribute('rel', [...rel].join(' '))
  })

  template.content.querySelectorAll('iframe').forEach((frame) => {
    frame.removeAttribute('srcdoc')
    frame.setAttribute('sandbox', isolatedContentSandbox)
    frame.setAttribute('referrerpolicy', 'no-referrer')

    if (!frame.hasAttribute('loading')) {
      frame.setAttribute('loading', 'lazy')
    }
  })

  if (harmonizeStorefront) {
    template.content.querySelectorAll('style').forEach((styleNode) => {
      if (styleNode.textContent) {
        styleNode.textContent = harmonizeCustomHomeCss(styleNode.textContent)
      }
    })
  }

  return template.innerHTML
}

function sanitizeHtmlContent(
  content: string,
  variant: HtmlContentVariant,
  harmonizeStorefront: boolean
): string {
  if (variant === 'isolated') {
    const html = DOMPurify.sanitize(content, isolatedSanitizeOptions)

    return hardenIsolatedHtml(html, harmonizeStorefront)
  }

  return rewriteHtmlUrlsForEnvironment(DOMPurify.sanitize(content))
}

function syncDarkClass(wrapper: HTMLElement): void {
  const isDark = document.documentElement.classList.contains('dark')
  wrapper.classList.toggle('dark', isDark)
  const preset = document.documentElement.getAttribute('data-theme-preset')
  if (preset) {
    wrapper.setAttribute('data-theme-preset', preset)
  } else {
    wrapper.removeAttribute('data-theme-preset')
  }
}

function IsolatedHtmlContent(props: {
  className?: string
  html: string
  harmonizeStorefront: boolean
  onClick?: React.MouseEventHandler<HTMLDivElement>
}): React.ReactElement {
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) {
      return
    }

    const shadowRoot =
      container.shadowRoot ?? container.attachShadow({ mode: 'open' })
    const applicationStyleNodes = [
      ...document.head.querySelectorAll<HTMLLinkElement | HTMLStyleElement>(
        'style, link[rel="stylesheet"]'
      ),
    ].map((node) => node.cloneNode(true))

    const wrapper = document.createElement('div')
    syncDarkClass(wrapper)
    wrapper.innerHTML = props.html

    const contentTemplate = document.createElement('template')
    contentTemplate.innerHTML = isolatedContentBaseStyles

    const nodes: Node[] = [
      ...applicationStyleNodes,
      contentTemplate.content,
      wrapper,
    ]

    if (props.harmonizeStorefront) {
      const overrideTemplate = document.createElement('template')
      overrideTemplate.innerHTML = customHomeAstryxOverrideStyles
      nodes.push(overrideTemplate.content)
    }

    shadowRoot.replaceChildren(...nodes)

    const observer = new MutationObserver(() => syncDarkClass(wrapper))
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme-preset'],
    })

    return () => observer.disconnect()
  }, [props.html, props.harmonizeStorefront])

  return (
    <div
      ref={containerRef}
      className={cn('block w-full', props.className)}
      onClick={props.onClick}
    />
  )
}

export function HtmlContent(props: HtmlContentProps) {
  const variant = props.variant ?? 'inline'
  const harmonizeStorefront = Boolean(
    props.className?.includes('custom-home-content')
  )
  const html = useMemo(
    () => sanitizeHtmlContent(props.content, variant, harmonizeStorefront),
    [props.content, variant, harmonizeStorefront]
  )

  if (variant === 'isolated') {
    return (
      <IsolatedHtmlContent
        className={props.className}
        html={html}
        harmonizeStorefront={harmonizeStorefront}
        onClick={props.onClick}
      />
    )
  }

  return (
    <div
      className={cn(
        'prose prose-neutral dark:prose-invert max-w-none',
        props.className
      )}
      onClick={props.onClick}
      // eslint-disable-next-line react/no-danger -- html is sanitized above
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}
