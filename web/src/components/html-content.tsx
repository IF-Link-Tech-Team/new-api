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
 * borders, and BigFish banners conform to Meta Astryx Neutral surfaces.
 */
const customHomeAstryxOverrideStyles = `
<style data-astryx-storefront-override>
  .badge,
  .badge--accent,
  .badge--info,
  .badge--blue,
  .badge--primary,
  .hero-badge,
  .status-badge,
  .eyebrow,
  [class*='beta-badge'],
  [class*='beta-pill'] {
    background: var(--secondary, #e8e8e8) !important;
    color: var(--foreground, #000000) !important;
    border-color: var(--border, rgba(0, 0, 0, 0.12)) !important;
    box-shadow: none !important;
  }

  .plan-card--recommended,
  .pack-card--featured {
    border-color: color-mix(
      in srgb,
      var(--foreground, #000000) 32%,
      transparent
    ) !important;
    box-shadow: 0 2px 12px rgba(0, 0, 0, 0.06) !important;
  }

  .dark .plan-card--recommended,
  .dark .pack-card--featured {
    box-shadow: 0 2px 16px rgba(0, 0, 0, 0.35) !important;
  }

  .purchase-button--active,
  .iflink-button {
    background: var(--primary, #1b1b1b) !important;
    color: var(--primary-foreground, #ffffff) !important;
    border-color: var(--primary, #1b1b1b) !important;
  }

  .purchase-button--active:hover,
  .iflink-button:hover {
    opacity: 0.9;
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

function hardenIsolatedHtml(html: string, harmonizeStorefront: boolean): string {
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
