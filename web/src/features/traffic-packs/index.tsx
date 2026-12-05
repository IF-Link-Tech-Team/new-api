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
import { useNavigate } from '@tanstack/react-router'
import {
  AlertCircle,
  BookOpenCheck,
  CheckCircle2,
  Clock3,
  Copy,
  KeyRound,
  Loader2,
  Package,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { SectionPageLayout } from '@/components/layout'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import {
  getApiKeys,
  fetchTokenKey,
  rotateEntitlementToken,
} from '@/features/keys/api'
import { ensureApiKeyPrefix } from '@/features/keys/lib/api-key'
import type { ApiKey } from '@/features/keys/types'
import {
  getPublicPlans,
  getSelfSubscriptionFull,
  getSelfSubscriptionOrders,
} from '@/features/subscriptions/api'
import type {
  PlanRecord,
  SubscriptionOrderStatus,
  UserSubscriptionRecord,
} from '@/features/subscriptions/types'
import { formatQuotaAsComputePoints } from '@/lib/compute-points'
import { formatQuota } from '@/lib/format'
import { cn } from '@/lib/utils'

import { ModelIdList } from './components/model-id-list'
import {
  getProductComputePointsLabel,
  getProductDisplayName,
  IF_LEARN_PRODUCT_NAME,
  isIfLearnPlan,
  parseModelScope,
  parseProductDisplay,
} from './lib/product-display'

function formatDate(unix: number): string {
  return new Date(unix * 1000).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function productLabel(productType?: string): string {
  switch (productType) {
    case 'monthly_subscription':
      return '月套餐'
    case 'pack_ds_glm':
      return 'DS / GLM 性价比包'
    case 'pack_qwen':
      return 'Qwen 专项包'
    case 'pack_k3':
      return 'Kimi K3 专项包'
    case 'pack_deepseek_classroom':
      return IF_LEARN_PRODUCT_NAME
    default:
      return '专项流量包'
  }
}

function keyProvisioningLabel(
  isMonthly: boolean,
  isClassroom: boolean
): string {
  if (isMonthly) return '本周期沿用同一专属 Key'
  if (isClassroom) return '兑换后生成独立专属 Key'
  return '购买后生成独立专属 Key'
}

function orderState(order: SubscriptionOrderStatus): {
  label: string
  tone: string
  kind: 'error' | 'pending' | 'success'
} {
  if (order.status === 'paid_review') {
    return {
      label: 'Payment received; awaiting compensation review',
      tone: 'text-destructive',
      kind: 'error',
    }
  }
  if (order.status !== 'success') {
    return order.status === 'pending'
      ? { label: '等待支付', tone: 'text-amber-600', kind: 'pending' }
      : { label: '订单未完成', tone: 'text-muted-foreground', kind: 'pending' }
  }
  if (order.provisioning_status === 'provisioned') {
    return {
      label: '权益与 Key 已到账',
      tone: 'text-emerald-600',
      kind: 'success',
    }
  }
  if (order.provisioning_status === 'failed') {
    return {
      label: '到账异常，等待恢复',
      tone: 'text-destructive',
      kind: 'error',
    }
  }
  return { label: '已支付，正在配置 Key', tone: 'text-amber-600', kind: 'pending' }
}

export function TrafficPacks({
  category = 'package',
  title = '流量包',
}: {
  category?: 'package' | 'subscription'
  title?: string
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [plans, setPlans] = useState<PlanRecord[]>([])
  const [subscriptions, setSubscriptions] = useState<UserSubscriptionRecord[]>(
    []
  )
  const [tokens, setTokens] = useState<ApiKey[]>([])
  const [orders, setOrders] = useState<SubscriptionOrderStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [revealedKeys, setRevealedKeys] = useState<Record<number, string>>({})
  const [keyBusy, setKeyBusy] = useState<number | null>(null)

  const loadData = useCallback(async () => {
    setError('')
    try {
      const [planRes, selfRes, tokenRes, orderRes] = await Promise.all([
        getPublicPlans(),
        getSelfSubscriptionFull(),
        getApiKeys({ p: 1, size: 100 }),
        getSelfSubscriptionOrders(),
      ])
      setPlans(
        (planRes.data || []).filter((item) => item.plan.category === category)
      )
      setSubscriptions(
        (selfRes.data?.all_subscriptions || []).filter(
          (item) => item.plan_category === category
        )
      )
      setTokens((tokenRes.data?.items || []) as ApiKey[])
      setOrders(orderRes.data || [])
    } catch {
      setError(
        '商品与权益数据加载失败：无法连接账户与商品接口，或当前网络不稳定。请检查网络后点击“刷新状态”重试。'
      )
    } finally {
      setLoading(false)
    }
  }, [category])

  useEffect(() => {
    void loadData()
  }, [loadData])

  const returnedTradeNo = useMemo(() => {
    const params = new URLSearchParams(window.location.search)
    return (
      params.get('iflinkpay_return') ||
      params.get('alipay_return') ||
      sessionStorage.getItem('cilai_pending_subscription_order') ||
      ''
    )
  }, [])

  useEffect(() => {
    if (!returnedTradeNo) return
    let stopped = false
    let attempt = 0
    const poll = async () => {
      attempt += 1
      try {
        const response = await getSelfSubscriptionOrders(returnedTradeNo)
        const order = response.data?.[0]
        if (order && !stopped) {
          setOrders((current) => [
            order,
            ...current.filter((item) => item.trade_no !== order.trade_no),
          ])
          if (order.status === 'paid_review' || order.status === 'expired') {
            return
          }
          if (
            order.status === 'success' &&
            order.provisioning_status === 'provisioned'
          ) {
            sessionStorage.removeItem('cilai_pending_subscription_order')
            window.history.replaceState({}, '', window.location.pathname)
            await loadData()
            toast.success('支付成功，权益与专属 Key 已到账')
            return
          }
        }
      } catch {
        // A later poll can recover from a transient request failure.
      }
      if (!stopped && attempt < 20) window.setTimeout(poll, 1500)
    }
    void poll()
    return () => {
      stopped = true
    }
  }, [loadData, returnedTradeNo])

  const tokenBySubscription = useMemo(() => {
    const map = new Map<number, ApiKey>()
    for (const token of tokens) {
      if (token.user_subscription_id) {
        map.set(token.user_subscription_id, token)
      }
    }
    return map
  }, [tokens])

  const activeMonthly = useMemo(
    () =>
      subscriptions.find(
        (item) =>
          item.subscription.status === 'active' &&
          item.subscription.end_time > Date.now() / 1000 &&
          item.subscription.product_type === 'monthly_subscription'
      ),
    [subscriptions]
  )

  const unresolvedOrders = orders.filter(
    (order) =>
      order.status === 'pending' ||
      order.status === 'paid_review' ||
      (order.status === 'success' &&
        order.provisioning_status !== 'provisioned')
  )

  const revealKey = async (tokenId: number) => {
    setKeyBusy(tokenId)
    try {
      const response = await fetchTokenKey(tokenId)
      const key = response.data?.key
      if (!response.success || !key) throw new Error()
      setRevealedKeys((current) => ({
        ...current,
        [tokenId]: ensureApiKeyPrefix(key),
      }))
    } catch {
      toast.error(
        '读取专属 Key 失败：接口暂未返回密钥数据。请点击“查看 Key”重试，或刷新页面后再试。'
      )
    } finally {
      setKeyBusy(null)
    }
  }

  const rotateKey = async (tokenId: number) => {
    if (
      !window.confirm(
        '轮换后旧 Key 会立即失效，客户端需同步更换新 Key。确认立即轮换？'
      )
    ) {
      return
    }
    setKeyBusy(tokenId)
    try {
      const response = await rotateEntitlementToken(tokenId)
      const key = response.data?.key
      if (!response.success || !key) throw new Error()
      setRevealedKeys((current) => ({
        ...current,
        [tokenId]: ensureApiKeyPrefix(key),
      }))
      toast.success('专属 Key 已安全轮换')
    } catch {
      toast.error(
        '轮换专属 Key 失败：服务端暂未完成密钥更新，原 Key 仍可能有效。请稍后重新点击“轮换 Key”。'
      )
    } finally {
      setKeyBusy(null)
    }
  }

  const copy = async (value: string, successLabel = 'Key 已复制') => {
    try {
      await navigator.clipboard.writeText(value)
      toast.success(successLabel)
    } catch {
      toast.error(
        '复制失败：浏览器未授予剪贴板权限。请手动选中文本后按 Ctrl+C / Cmd+C 复制。'
      )
    }
  }

  return (
    <SectionPageLayout>
      <SectionPageLayout.Title>{title}</SectionPageLayout.Title>
      <SectionPageLayout.Content>
        <div className='mx-auto flex w-full max-w-7xl flex-col gap-6 pb-8'>
          {returnedTradeNo && unresolvedOrders.length > 0 && (
            <Alert>
              <Loader2 className='h-4 w-4 animate-spin' />
              <AlertDescription className='max-w-[65ch]'>
                正在确认支付与 Key 配置状态。只有显示“权益与 Key
                已到账”后才算完成。
              </AlertDescription>
            </Alert>
          )}

          {error && (
            <Alert variant='destructive'>
              <AlertCircle className='h-4 w-4' />
              <AlertDescription className='flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between'>
                <span className='max-w-[65ch]'>{error}</span>
                <Button
                  type='button'
                  variant='outline'
                  className='min-h-11 h-11 shrink-0 whitespace-nowrap'
                  onClick={() => void loadData()}
                >
                  <RefreshCw className='mr-2 h-4 w-4' />
                  重试加载
                </Button>
              </AlertDescription>
            </Alert>
          )}

          <section id='available-plans'>
            <div className='mb-4 flex flex-wrap items-center justify-between gap-3'>
              <h2 className='text-lg font-semibold'>可购买商品</h2>
              <Button
                variant='outline'
                onClick={() => void loadData()}
                className='min-h-11 h-11 whitespace-nowrap'
              >
                <RefreshCw className='mr-2 h-4 w-4' />
                刷新状态
              </Button>
            </div>
            {(() => {
              if (loading) {
                return (
                  <div className='grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3'>
                    {['a', 'b', 'c'].map((key) => (
                      <Skeleton key={key} className='h-64 rounded-xl' />
                    ))}
                  </div>
                )
              }
              if (plans.length === 0) {
                return (
                  <Card>
                    <CardContent className='flex flex-wrap items-center justify-center gap-3 py-10'>
                      <Button
                        type='button'
                        variant='outline'
                        className='min-h-11 h-11'
                        onClick={() => void loadData()}
                      >
                        <RefreshCw className='mr-2 h-4 w-4' />
                        刷新商品列表
                      </Button>
                      <Button
                        type='button'
                        className='min-h-11 h-11'
                        onClick={() => void navigate({ to: '/pricing' })}
                      >
                        查看定价
                      </Button>
                    </CardContent>
                  </Card>
                )
              }
              return (
                <div className='grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3'>
                  {plans.map((item) => {
                    const plan = item.plan
                    const display = parseProductDisplay(plan.display_metadata)
                    const isRecommended = display.recommended === true
                    const isMonthly =
                      plan.product_type === 'monthly_subscription'
                    const isClassroom = isIfLearnPlan(plan)
                    const computePoints = getProductComputePointsLabel(plan)
                    const currentTier =
                      activeMonthly?.subscription.product_tier || 0
                    const tier = plan.product_tier || 0
                    const sameTier =
                      isMonthly && currentTier === tier && currentTier > 0
                    const lowerTier = isMonthly && currentTier > tier
                    const higherTier =
                      isMonthly && currentTier > 0 && tier > currentTier
                    const disabled = !plan.enabled || sameTier || lowerTier
                    const models = parseModelScope(plan.model_scope)
                    const billingMultipliers = item.billing_multipliers || {}
                    let purchaseLabel = display.button_label || t('Buy now')
                    if (!plan.enabled) {
                      purchaseLabel = t('Not available for purchase')
                    }
                    if (sameTier) {
                      purchaseLabel = '当前档位'
                    } else if (lowerTier) {
                      purchaseLabel = '当前周期不可降档'
                    } else if (higherTier) {
                      purchaseLabel = `补差升级 ¥${(
                        plan.price_amount -
                        Number(
                          activeMonthly?.subscription.price_amount_snapshot || 0
                        )
                      ).toFixed(1)}`
                    }
                    return (
                      <Card
                        key={plan.id}
                        className={cn(
                          'relative overflow-hidden',
                          isRecommended &&
                            'border-2 border-[var(--if-signal-border)] shadow-sm',
                          !plan.enabled && 'opacity-60'
                        )}
                      >
                        {display.image && (
                          <img
                            src={display.image}
                            alt={display.image_alt || plan.title}
                            loading='lazy'
                            className='h-40 w-full object-contain'
                          />
                        )}
                        <CardHeader>
                          <div className='flex items-center gap-2'>
                            {isMonthly ? (
                              <Sparkles className='text-primary h-5 w-5' />
                            ) : (
                              <Package className='text-primary h-5 w-5' />
                            )}
                            <CardTitle className='text-base'>
                              {getProductDisplayName(plan)}
                            </CardTitle>
                          </div>
                          {plan.subtitle?.trim() ? (
                            <CardDescription className='max-w-[65ch]'>
                              {plan.subtitle}
                            </CardDescription>
                          ) : null}
                        </CardHeader>
                        <CardContent className='space-y-4'>
                          <div>
                            {display.reference_price && (
                              <p className='text-muted-foreground text-sm'>
                                {display.reference_price}
                              </p>
                            )}
                            <span className='text-3xl font-semibold tabular-nums'>
                              {plan.currency === 'CNY' ? '¥' : '$'}
                              {plan.price_amount.toFixed(2)}
                            </span>
                            <span className='text-muted-foreground ml-1 text-sm'>
                              /{' '}
                              {plan.duration_unit === 'custom'
                                ? plan.custom_seconds
                                : plan.duration_value}{' '}
                              {t(
                                plan.duration_unit === 'custom'
                                  ? 'Seconds'
                                  : plan.duration_unit
                              )}
                            </span>
                          </div>
                          {computePoints ? (
                            <div className='bg-muted/40 rounded-md border px-3 py-3'>
                              <p className='text-muted-foreground text-xs'>
                                {t('Total compute points')}
                              </p>
                              <p className='mt-1 font-semibold tabular-nums'>
                                {computePoints}
                              </p>
                            </div>
                          ) : null}
                          <div className='space-y-2 text-sm'>
                            {Object.keys(billingMultipliers).length === 0 ? (
                              <p className='flex items-center gap-2'>
                                <ShieldCheck className='h-4 w-4 text-emerald-600' />
                                {t('Versioned base price')} ×
                                {Number(plan.billing_multiplier || 1).toFixed(
                                  2
                                )}{' '}
                                扣费
                              </p>
                            ) : null}
                            <p className='flex items-center gap-2'>
                              <KeyRound className='text-foreground h-4 w-4' />
                              {keyProvisioningLabel(isMonthly, isClassroom)}
                            </p>
                            {display.benefits?.map((benefit) => (
                              <p key={benefit} className='max-w-[65ch]'>
                                {benefit}
                              </p>
                            ))}
                            {plan.course_eligible && (
                              <p className='flex items-center gap-2'>
                                <BookOpenCheck className='h-4 w-4 text-amber-600' />
                                含首期基础课程权益
                              </p>
                            )}
                          </div>
                          <ModelIdList
                            models={models}
                            billingMultipliers={billingMultipliers}
                          />
                          <Button
                            className='min-h-11 h-11 w-full whitespace-nowrap'
                            disabled={disabled}
                            onClick={() =>
                              void navigate({
                                to: '/checkout',
                                search: { product_id: item.product_id },
                              })
                            }
                          >
                            {purchaseLabel}
                          </Button>
                        </CardContent>
                      </Card>
                    )
                  })}
                </div>
              )
            })()}
          </section>

          {unresolvedOrders.length > 0 && (
            <section>
              <h2 className='mb-3 text-lg font-semibold'>处理中订单</h2>
              <div className='space-y-2'>
                {unresolvedOrders.map((order) => {
                  const state = orderState(order)
                  let stateIcon = <Clock3 className='h-4 w-4 shrink-0' />
                  if (state.kind === 'error') {
                    stateIcon = <AlertCircle className='h-4 w-4 shrink-0' />
                  } else if (state.kind === 'success') {
                    stateIcon = <CheckCircle2 className='h-4 w-4 shrink-0' />
                  }
                  return (
                    <Card key={order.trade_no}>
                      <CardContent className='flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between'>
                        <div>
                          <p className='font-medium'>{order.plan_title}</p>
                          <p className='text-muted-foreground text-xs'>
                            {order.trade_no} ·{' '}
                            {order.order_type === 'upgrade'
                              ? '补差升级'
                              : '新购'}
                          </p>
                        </div>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 text-sm font-medium',
                            state.tone
                          )}
                        >
                          {stateIcon}
                          {t(state.label)}
                        </span>
                      </CardContent>
                    </Card>
                  )
                })}
              </div>
            </section>
          )}

          <section>
            <h2 className='mb-3 text-lg font-semibold'>
              {category === 'subscription' ? '我的订阅' : '我的权益实例'}
            </h2>
            {!loading && subscriptions.length === 0 ? (
              <Card>
                <CardContent className='flex flex-wrap items-center justify-center gap-3 py-10'>
                  {plans.length > 0 ? (
                    <Button
                      type='button'
                      className='min-h-11 h-11'
                      onClick={() =>
                        document
                          .querySelector('#available-plans')
                          ?.scrollIntoView({ behavior: 'smooth' })
                      }
                    >
                      选购商品
                    </Button>
                  ) : (
                    <Button
                      type='button'
                      className='min-h-11 h-11'
                      onClick={() => void navigate({ to: '/pricing' })}
                    >
                      查看定价
                    </Button>
                  )}
                  <Button
                    type='button'
                    variant='outline'
                    className='min-h-11 h-11'
                    onClick={() => void loadData()}
                  >
                    <RefreshCw className='mr-2 h-4 w-4' />
                    刷新状态
                  </Button>
                </CardContent>
              </Card>
            ) : (
              <div className='space-y-4'>
                {subscriptions.map((item) => {
                  const sub = item.subscription
                  const total = Number(sub.amount_total || 0)
                  const used = Number(sub.amount_used || 0)
                  const remaining = Math.max(0, total - used)
                  const usage =
                    total > 0 ? Math.min(100, (used / total) * 100) : 0
                  const faceValue = Number(
                    sub.price_amount_snapshot || item.plan_price_amount || 0
                  )
                  const remainingValue =
                    total > 0 ? faceValue * (remaining / total) : 0
                  const isPackage = item.plan_category === 'package'
                  const showComputePoints =
                    isPackage || sub.product_type === 'monthly_subscription'
                  const models = parseModelScope(sub.model_scope)
                  const billingMultipliers = item.billing_multipliers || {}
                  const token = tokenBySubscription.get(sub.id)
                  const revealed = token ? revealedKeys[token.id] : ''
                  const isActive =
                    sub.status === 'active' && sub.end_time > Date.now() / 1000
                  let keyContent = (
                    <p className='text-muted-foreground max-w-[65ch] text-sm'>
                      该实例已结束。
                    </p>
                  )
                  if (isActive && !token) {
                    keyContent = (
                      <p className='flex max-w-[65ch] items-center gap-2 text-sm text-amber-600'>
                        <Clock3 className='h-4 w-4 shrink-0' />
                        正在恢复 Key 配置，请刷新状态。不要手动创建共享 Key。
                      </p>
                    )
                  } else if (token) {
                    keyContent = (
                      <div className='flex flex-col gap-2 sm:flex-row sm:items-center'>
                        <code className='bg-muted min-w-0 flex-1 truncate rounded-md px-3 py-2 text-xs'>
                          {revealed || token.key || 'sk-********'}
                        </code>
                        <div className='flex flex-wrap gap-2'>
                          <Button
                            size='sm'
                            variant='outline'
                            disabled={keyBusy === token.id}
                            onClick={() => void revealKey(token.id)}
                            className='min-h-11 h-11 whitespace-nowrap px-3'
                          >
                            {keyBusy === token.id ? (
                              <Loader2 className='mr-1 h-4 w-4 animate-spin' />
                            ) : (
                              <KeyRound className='mr-1 h-4 w-4' />
                            )}
                            查看 Key
                          </Button>
                          <Button
                            size='sm'
                            variant='outline'
                            disabled={!revealed}
                            onClick={() => revealed && void copy(revealed)}
                            className='min-h-11 h-11 whitespace-nowrap px-3'
                          >
                            <Copy className='mr-1 h-4 w-4' />
                            复制 Key
                          </Button>
                          <Button
                            size='sm'
                            variant='outline'
                            disabled={keyBusy === token.id}
                            onClick={() => void rotateKey(token.id)}
                            className='min-h-11 h-11 whitespace-nowrap px-3'
                          >
                            <RefreshCw className='mr-1 h-4 w-4' />
                            轮换 Key
                          </Button>
                        </div>
                      </div>
                    )
                  }
                  return (
                    <Card key={sub.id} id={`subscription-${sub.id}`}>
                      <CardHeader>
                        <div className='flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between'>
                          <div>
                            <CardTitle className='text-base'>
                              {sub.product_type === 'pack_deepseek_classroom'
                                ? IF_LEARN_PRODUCT_NAME
                                : item.plan_title ||
                                  productLabel(sub.product_type)}
                            </CardTitle>
                            <CardDescription>
                              实例 #{sub.id} · {productLabel(sub.product_type)}
                            </CardDescription>
                          </div>
                          <Badge
                            variant={isActive ? 'default' : 'secondary'}
                            className='inline-flex items-center gap-1.5'
                          >
                            {isActive ? (
                              <CheckCircle2 className='h-3.5 w-3.5' />
                            ) : (
                              <Clock3 className='h-3.5 w-3.5' />
                            )}
                            {isActive ? '使用中' : '已结束'}
                          </Badge>
                        </div>
                      </CardHeader>
                      <CardContent className='space-y-5'>
                        <div
                          className={cn(
                            'grid grid-cols-1 gap-3 text-sm sm:grid-cols-3',
                            showComputePoints && 'lg:grid-cols-4'
                          )}
                        >
                          <div>
                            <p className='text-muted-foreground text-xs'>
                              {showComputePoints
                                ? t('Remaining compute points')
                                : t('Remaining cycle benefit')}
                            </p>
                            <p className='mt-1 font-medium tabular-nums'>
                              {showComputePoints
                                ? formatQuotaAsComputePoints(remaining)
                                : `¥${remainingValue.toFixed(2)}`}
                            </p>
                          </div>
                          {showComputePoints ? (
                            <div>
                              <p className='text-muted-foreground text-xs'>
                                {t('Total compute points')}
                              </p>
                              <p className='mt-1 font-medium tabular-nums'>
                                {formatQuotaAsComputePoints(total)}
                              </p>
                            </div>
                          ) : null}
                          <div>
                            <p className='text-muted-foreground text-xs'>
                              当前周期
                            </p>
                            <p className='mt-1 font-medium tabular-nums'>
                              {formatDate(sub.start_time)} 至{' '}
                              {formatDate(sub.end_time)}
                            </p>
                          </div>
                          <div>
                            <p className='text-muted-foreground text-xs'>
                              扣费倍率
                            </p>
                            <p className='mt-1 font-medium tabular-nums'>
                              {Object.keys(billingMultipliers).length > 0
                                ? '按模型计价'
                                : `${t('Versioned base price')} ×${Number(
                                    sub.billing_multiplier || 1
                                  ).toFixed(2)}`}
                            </p>
                          </div>
                        </div>
                        <div>
                          <div className='mb-2 flex items-center justify-between text-xs'>
                            <span className='text-muted-foreground tabular-nums'>
                              {t('Used {{used}} · Remaining {{remaining}}', {
                                used: showComputePoints
                                  ? formatQuotaAsComputePoints(used)
                                  : formatQuota(used),
                                remaining: showComputePoints
                                  ? formatQuotaAsComputePoints(remaining)
                                  : formatQuota(remaining),
                              })}
                            </span>
                            <span className='tabular-nums'>
                              {usage.toFixed(1)}%
                            </span>
                          </div>
                          <Progress value={usage} className='h-2' />
                        </div>
                        {sub.course_eligible && (
                          <p className='flex items-center gap-2 text-sm text-amber-700 dark:text-amber-400'>
                            <BookOpenCheck className='h-4 w-4 shrink-0' />
                            首期基础课程资格已记录，套餐到期后仍保留
                          </p>
                        )}
                        {models.length > 0 ? (
                          <div className='rounded-lg border p-3'>
                            <ModelIdList
                              models={models}
                              billingMultipliers={billingMultipliers}
                            />
                          </div>
                        ) : null}
                        <div className='rounded-lg border p-3'>
                          <div className='mb-2 flex items-center gap-2'>
                            <KeyRound className='h-4 w-4' />
                            <span className='text-sm font-medium'>
                              实例专属 Key
                            </span>
                          </div>
                          {keyContent}
                        </div>
                      </CardContent>
                    </Card>
                  )
                })}
              </div>
            )}
          </section>

          <Card>
            <CardContent className='flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between'>
              <div className='flex min-w-0 items-center gap-2 text-sm'>
                <span className='text-muted-foreground shrink-0'>
                  API Base URL
                </span>
                <code className='bg-muted truncate rounded-md px-2 py-1 text-xs'>
                  {window.location.origin}/v1
                </code>
              </div>
              <Button
                type='button'
                variant='outline'
                className='min-h-11 h-11 shrink-0 whitespace-nowrap'
                onClick={() =>
                  void copy(`${window.location.origin}/v1`, '接口地址已复制')
                }
              >
                <Copy className='mr-2 h-4 w-4' />
                复制接口地址
              </Button>
            </CardContent>
          </Card>
        </div>
      </SectionPageLayout.Content>
    </SectionPageLayout>
  )
}
