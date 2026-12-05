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
import { RefreshCw, RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'

export interface EmptyStateProps {
  searchQuery?: string
  hasActiveFilters: boolean
  onClearFilters: () => void
  onRefresh?: () => void
}

export function EmptyState(props: EmptyStateProps) {
  const { t } = useTranslation()
  const hasSearch = Boolean(props.searchQuery?.trim())

  let action: React.ReactNode = null
  if (props.hasActiveFilters || hasSearch) {
    action = (
      <Button
        variant='outline'
        className='min-h-11 h-11 gap-2 px-4'
        onClick={props.onClearFilters}
      >
        <RotateCcw className='size-4' />
        {t('Clear all filters')}
      </Button>
    )
  } else if (props.onRefresh) {
    action = (
      <Button
        variant='outline'
        className='min-h-11 h-11 gap-2 px-4'
        onClick={props.onRefresh}
      >
        <RefreshCw className='size-4' />
        {t('Reload models')}
      </Button>
    )
  }

  return (
    <div className='flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-12 text-center'>
      {action}
    </div>
  )
}
