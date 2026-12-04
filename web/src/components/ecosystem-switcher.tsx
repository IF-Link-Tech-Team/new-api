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
import { ArrowUpRight, Check, LayoutGrid } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  fetchEcosystemSites,
  getEcosystemSites,
  type EcosystemSite,
} from '@/lib/ecosystem'
import { cn } from '@/lib/utils'

export function EcosystemSwitcher({ className }: { className?: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [sites, setSites] = useState<EcosystemSite[]>(() => getEcosystemSites())

  useEffect(() => {
    const controller = new AbortController()
    const load = async () => {
      const next = await fetchEcosystemSites(undefined, controller.signal)
      if (!controller.signal.aborted) {
        setSites(next)
      }
    }
    void load()
    return () => controller.abort()
  }, [])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant='ghost'
            size='icon'
            className={cn('size-9', className)}
            aria-label={t('IF.Link Ecosystem')}
          />
        }
      >
        <LayoutGrid className='size-[1.15rem]' />
      </PopoverTrigger>
      <PopoverContent
        align='end'
        sideOffset={8}
        className='bg-popover text-popover-foreground border-border w-[min(22rem,calc(100vw-1rem))] gap-2.5 p-3'
      >
        <PopoverHeader className='gap-0.5 px-1'>
          <PopoverTitle className='text-xs font-semibold tracking-wide uppercase'>
            IF.Link
          </PopoverTitle>
          <p className='text-muted-foreground text-xs'>
            {t('Switch across IF.Link ecosystem services')}
          </p>
        </PopoverHeader>

        <div className='grid grid-cols-2 gap-1.5'>
          {sites.map((site) => {
            if (site.current) {
              return (
                <div
                  key={site.id}
                  aria-current='page'
                  className='bg-secondary text-foreground border-foreground/20 flex flex-col gap-0.5 rounded-lg border px-2.5 py-2'
                >
                  <div className='flex items-center justify-between gap-1'>
                    <span className='truncate text-xs font-semibold'>
                      {site.name}
                    </span>
                    <Check className='text-foreground size-3.5 shrink-0' />
                  </div>
                  {site.description && (
                    <span className='text-muted-foreground truncate text-[11px]'>
                      {site.description}
                    </span>
                  )}
                </div>
              )
            }

            return (
              <a
                key={site.id}
                href={site.url}
                rel='noopener noreferrer'
                onClick={() => setOpen(false)}
                className='group hover:bg-accent border-border/60 flex flex-col gap-0.5 rounded-lg border px-2.5 py-2 transition-colors'
              >
                <div className='flex items-center justify-between gap-1'>
                  <span className='text-foreground truncate text-xs font-medium'>
                    {site.name}
                  </span>
                  <ArrowUpRight className='text-muted-foreground group-hover:text-foreground size-3 shrink-0 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5' />
                </div>
                {site.description && (
                  <span className='text-muted-foreground truncate text-[11px]'>
                    {site.description}
                  </span>
                )}
              </a>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}
