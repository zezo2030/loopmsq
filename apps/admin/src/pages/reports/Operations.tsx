import { useEffect, useState } from 'react'
import { Alert, Button, Card, Col, DatePicker, Modal, Row, Select, Space, Statistic, Table, Tabs, message } from 'antd'
import type { TFunction } from 'i18next'
import dayjs, { type Dayjs } from 'dayjs'
import { useTranslation } from 'react-i18next'
import { apiGet } from '../../api'
import { cell, exportExcel, printPdf, type ReportCol, type ReportSection } from './reportExport'

type R = Record<string, string | number | boolean | null>
type Col = ReportCol<R>
type Section = ReportSection<R>
type Capped = { rows: R[]; rowsTruncated: boolean }
type Data = Record<string, unknown> & Partial<Capped>

const TABS = ['customers', 'subscriptions', 'events', 'offers', 'gifts', 'tickets', 'visits'] as const
type Tab = (typeof TABS)[number]
const KINDS: Partial<Record<Tab, string[]>> = {
  events: ['event', 'trip'],
  offers: ['regular', 'welcome', 'campaign', 'reward'],
  tickets: ['ticket', 'offer', 'event', 'trip', 'free'],
  visits: ['ticket', 'offer', 'subscription', 'event', 'trip', 'free'],
}

const METHODS = ['apple_pay', 'mada', 'credit_card', 'debit_card', 'samsung_pay', 'wallet', 'cash', 'bank_transfer', 'other']
// Order statuses of each tab and their locale prefix; coupons have none.
const STATUSES: Partial<Record<Tab, { prefix: string; values: string[] }>> = {
  customers: { prefix: 'fin.status', values: ['completed', 'partially_refunded', 'refunded'] },
  subscriptions: { prefix: 'ops.sub_status', values: ['active', 'scheduled', 'depleted', 'expired', 'cancelled'] },
  events: {
    prefix: 'ops.req_status',
    values: ['submitted', 'pending', 'under_review', 'quoted', 'invoiced', 'approved', 'deposit_paid', 'paid', 'confirmed', 'completed', 'rejected', 'cancelled'],
  },
  tickets: { prefix: 'ops.tk', values: ['used', 'unused', 'expired', 'cancelled'] },
  gifts: { prefix: 'ops.gift_status', values: ['pending_claim', 'claimed', 'expired', 'cancelled', 'refunded'] },
}

const num = (v: unknown) => Number(v ?? 0)
const date = (v: unknown) => (v ? dayjs(v as string).format('YYYY-MM-DD') : '')
const dateTime = (v: unknown) => (v ? dayjs(v as string).format('YYYY-MM-DD HH:mm') : '')
const money2 = (v: unknown) => num(v).toFixed(2)
const sum = (rows: R[], k: string) => rows.reduce((s, r) => s + num(r[k]), 0)

// Summary sections are label/value rows; `money` marks the amounts.
function summary(t: TFunction, items: [string, unknown, boolean?][]): Section {
  return {
    key: 'summary',
    title: t('fin.summary'),
    cols: [
      { key: 'label', title: t('fin.item'), value: (r) => r.label },
      { key: 'value', title: t('fin.value'), value: (r) => (r.money ? num(r.value) : r.value) },
    ],
    rows: items.filter(([, v]) => v !== null && v !== undefined).map(([k, v, m]) => ({ label: t(k), value: v as number, money: !!m })),
  }
}

const col = (key: string, title: string, value: Col['value'], money = false): Col => ({ key, title, value, money })

function sectionsFor(tab: Tab, d: Data, t: TFunction): Section[] {
  const branch = col('branch', t('fin.branch'), (r) => r.branchName || t('fin.no_branch'))
  if (tab === 'customers') {
    const s = d.summary as R
    return [
      summary(t, [
        ['ops.registered', s.registered],
        ['ops.joined', s.joined],
        ['ops.customers', s.customers],
        ['ops.new', s.new],
        ['ops.returning', s.returning],
        ['ops.orders', s.orders],
        ['ops.spent', s.spent, true],
        ['ops.avg_spent', s.avgSpent, true],
      ]),
      {
        key: 'top',
        title: t('ops.top_spenders'),
        cols: [
          col('name', t('ops.customer'), (r) => r.name),
          col('phone', t('ops.phone'), (r) => r.phone),
          col('type', t('ops.type'), (r) => t(r.isNew ? 'ops.new' : 'ops.returning')),
          col('orders', t('ops.orders'), (r) => r.orders),
          col('spent', t('ops.spent'), (r) => num(r.spent), true),
          col('first', t('ops.first_order'), (r) => date(r.firstPaidAt)),
          col('last', t('ops.last_order'), (r) => date(r.lastPaidAt)),
          col('lifetime', t('ops.lifetime_orders'), (r) => r.lifetimeOrders),
        ],
        rows: d.rows ?? [],
      },
    ]
  }
  if (tab === 'subscriptions') {
    const s = d.summary as R
    return [
      summary(t, [
        ['ops.sub.sold', s.sold],
        ['ops.sub.active', s.active],
        ['ops.sub.scheduled', s.scheduled],
        ['ops.sub.expired', s.expired],
        ['ops.sub.depleted', s.depleted],
        ['ops.sub.ended', s.ended],
        ['ops.sub.renewed', s.renewed],
        ['ops.sub.renewal_rate', `${s.renewalRate}%`],
      ]),
      {
        key: 'plans',
        title: t('ops.sub.by_plan'),
        cols: [
          col('plan', t('ops.sub.plan'), (r) => r.plan),
          col('sold', t('ops.sub.sold'), (r) => r.sold),
          col('active', t('ops.sub.active'), (r) => r.active),
          col('scheduled', t('ops.sub.scheduled'), (r) => r.scheduled),
        ],
        rows: d.byPlan as R[],
      },
      {
        key: 'status',
        title: t('ops.by_status'),
        cols: [col('status', t('fin.status'), (r) => t(`ops.sub_status.${r.status}`)), col('count', t('fin.count'), (r) => r.count)],
        rows: d.byStatus as R[],
      },
      {
        key: 'details',
        title: t('fin.details'),
        cols: [
          col('createdAt', t('fin.date'), (r) => dateTime(r.createdAt)),
          col('customer', t('ops.customer'), (r) => r.customer),
          col('plan', t('ops.sub.plan'), (r) => r.plan),
          branch,
          col('status', t('fin.status'), (r) => t(`ops.sub_status.${r.status}`)),
          col('startedAt', t('ops.sub.started'), (r) => date(r.startedAt)),
          col('endsAt', t('ops.sub.ends'), (r) => date(r.endsAt)),
          col('remaining', t('ops.sub.remaining_hours'), (r) => r.remainingHours),
        ],
        rows: d.rows ?? [],
      },
    ]
  }
  if (tab === 'events') {
    const s = d.total as R
    const totals = [
      col('requests', t('ops.ev.requests'), (r) => r.requests),
      col('cancelled', t('ops.ev.cancelled'), (r) => r.cancelled),
      col('persons', t('ops.ev.persons'), (r) => r.persons),
      col('attended', t('ops.ev.attended'), (r) => `${r.attended} / ${r.issued}`),
      col('paid', t('ops.pay.paid'), (r) => r.paid),
      col('partial', t('ops.pay.partial'), (r) => r.partial),
      col('unpaid', t('ops.pay.unpaid'), (r) => r.unpaid),
      col('revenue', t('ops.ev.revenue'), (r) => num(r.revenue), true),
      col('outstanding', t('ops.ev.outstanding'), (r) => num(r.outstanding), true),
    ]
    return [
      summary(t, [
        ['ops.ev.requests', s.requests],
        ['ops.ev.cancelled', s.cancelled],
        ['ops.ev.persons', s.persons],
        ['ops.ev.issued', s.issued],
        ['ops.ev.attended', s.attended],
        ['ops.pay.paid', s.paid],
        ['ops.pay.partial', s.partial],
        ['ops.pay.unpaid', s.unpaid],
        ['ops.ev.revenue', s.revenue, true],
        ['ops.ev.outstanding', s.outstanding, true],
      ]),
      {
        key: 'kinds',
        title: t('ops.ev.by_kind'),
        cols: [col('kind', t('ops.type'), (r) => (r.kind === 'total' ? t('fin.total') : t(`ops.kind.${r.kind}`))), ...totals],
        rows: [...(d.byKind as R[]), s],
      },
      {
        key: 'status',
        title: t('ops.by_status'),
        cols: [
          col('kind', t('ops.type'), (r) => t(`ops.kind.${r.kind}`)),
          col('status', t('fin.status'), (r) => t(`ops.req_status.${r.status}`)),
          col('count', t('fin.count'), (r) => r.count),
        ],
        rows: d.byStatus as R[],
      },
      {
        key: 'details',
        title: t('fin.details'),
        cols: [
          col('eventDate', t('ops.ev.date'), (r) => dateTime(r.eventDate)),
          col('kind', t('ops.type'), (r) => t(`ops.kind.${r.kind}`)),
          col('title', t('ops.ev.title'), (r) => r.title),
          col('customer', t('ops.customer'), (r) => r.customer),
          branch,
          col('status', t('fin.status'), (r) => t(`ops.req_status.${r.status}`)),
          col('persons', t('ops.ev.persons'), (r) => r.persons),
          col('attended', t('ops.ev.attended'), (r) => `${r.attended} / ${r.issued}`),
          col('total', t('ops.ev.total'), (r) => (r.total == null ? '' : num(r.total)), true),
          col('paidAmount', t('ops.ev.revenue'), (r) => num(r.paid), true),
          col('state', t('ops.pay.state'), (r) => t(`ops.pay.${r.paymentState}`)),
        ],
        rows: d.rows ?? [],
      },
    ]
  }
  if (tab === 'offers') {
    const byKind = d.byKind as R[]
    const products = d.products as R[]
    const usage = [
      col('uses', t('ops.of.uses'), (r) => r.uses),
      col('customers', t('ops.customers'), (r) => r.customers),
      col('discount', t('fin.discounts'), (r) => num(r.discount), true),
      col('sales', t('ops.of.order_sales'), (r) => num(r.sales), true),
    ]
    return [
      summary(t, [
        ['ops.of.uses', sum(byKind, 'uses')],
        ['fin.discounts', sum(byKind, 'discount'), true],
        ['ops.of.order_sales', sum(byKind, 'sales'), true],
        ['ops.of.package_bookings', sum(products, 'bookings')],
        ['ops.of.package_sales', sum(products, 'sales'), true],
      ]),
      {
        key: 'kinds',
        title: t('ops.of.by_kind'),
        cols: [col('kind', t('ops.type'), (r) => t(`ops.kind.${r.kind}`)), col('coupons', t('ops.of.coupons'), (r) => r.coupons), ...usage],
        rows: byKind,
      },
      {
        key: 'coupons',
        title: t('ops.of.coupons'),
        cols: [
          col('code', t('ops.of.code'), (r) => r.code),
          col('kind', t('ops.type'), (r) => t(`ops.kind.${r.kind}`)),
          col('auto', t('fin.auto_discount'), (r) => (r.autoApply ? '✓' : '')),
          col('rule', t('ops.of.campaign_rule'), (r) => (r.campaignRule ? t(`ops.of.rule.${r.campaignRule}`) : '')),
          col('value', t('fin.value'), (r) => (r.discountType === 'percentage' ? `${num(r.discountValue)}%` : money2(r.discountValue))),
          col('active', t('ops.of.active'), (r) => (r.isActive ? '✓' : '')),
          col('starts', t('ops.sub.started'), (r) => date(r.startsAt)),
          col('ends', t('ops.sub.ends'), (r) => date(r.endsAt)),
          ...usage,
        ],
        rows: d.coupons as R[],
      },
      {
        key: 'products',
        title: t('ops.of.packages'),
        cols: [
          col('title', t('ops.ev.title'), (r) => r.title),
          col('bookings', t('ops.of.package_bookings'), (r) => r.bookings),
          col('quantity', t('ops.of.quantity'), (r) => r.quantity),
          col('sales', t('ops.of.package_sales'), (r) => num(r.sales), true),
        ],
        rows: products,
      },
    ]
  }
  if (tab === 'tickets') {
    const s = d.total as R
    const states = [
      col('issued', t('ops.tk.issued'), (r) => r.issued),
      col('used', t('ops.tk.used'), (r) => r.used),
      col('unused', t('ops.tk.unused'), (r) => r.unused),
      col('expired', t('ops.tk.expired'), (r) => r.expired),
      col('cancelled', t('ops.tk.cancelled'), (r) => r.cancelled),
      col('rate', t('ops.tk.used_rate'), (r) => `${r.usedRate}%`),
    ]
    return [
      summary(t, [
        ['ops.tk.issued', s.issued],
        ['ops.tk.used', s.used],
        ['ops.tk.unused', s.unused],
        ['ops.tk.expired', s.expired],
        ['ops.tk.cancelled', s.cancelled],
        ['ops.tk.used_rate', `${s.usedRate}%`],
      ]),
      {
        key: 'kinds',
        title: t('ops.ev.by_kind'),
        cols: [col('kind', t('ops.type'), (r) => (r.kind === 'total' ? t('fin.total') : t(`ops.kind.${r.kind}`))), ...states],
        rows: [...(d.byKind as R[]), s],
      },
      {
        key: 'details',
        title: t('fin.details'),
        cols: [
          col('createdAt', t('ops.tk.issued_at'), (r) => dateTime(r.createdAt)),
          col('kind', t('ops.type'), (r) => t(`ops.kind.${r.kind}`)),
          col('title', t('ops.ev.title'), (r) => r.title),
          col('customer', t('ops.customer'), (r) => r.customer),
          branch,
          col('persons', t('ops.ev.persons'), (r) => r.persons),
          col('state', t('fin.status'), (r) => t(`ops.tk.${r.state}`)),
          col('scannedAt', t('ops.tk.used_at'), (r) => dateTime(r.scannedAt)),
        ],
        rows: d.rows ?? [],
      },
    ]
  }
  if (tab === 'visits') {
    const s = d.summary as R
    return [
      summary(t, [
        ['ops.customers', s.customers],
        ['ops.vs.visits', s.visits],
        ['ops.vs.avg', s.avgVisits],
        ['ops.vs.repeat', s.repeat],
      ]),
      {
        key: 'top',
        title: t('ops.vs.top'),
        cols: [
          col('name', t('ops.customer'), (r) => r.name),
          col('phone', t('ops.phone'), (r) => r.phone),
          branch,
          col('visits', t('ops.vs.visits'), (r) => r.visits),
          col('scans', t('ops.vs.scans'), (r) => r.scans),
          col('first', t('ops.vs.first'), (r) => date(r.firstVisit)),
          col('last', t('ops.vs.last'), (r) => date(r.lastVisit)),
        ],
        rows: d.rows ?? [],
      },
    ]
  }
  // gifts
  const sources = d.bySource as R[]
  const orders = d.orders as Capped
  const grants = d.grants as Capped
  const gift = sources.find((x) => x.source === 'gift_order') ?? {}
  return [
    summary(t, [
      ['ops.gf.orders', gift.count],
      ['ops.gf.claimed', gift.used],
      ['ops.gf.value', gift.value, true],
      ['ops.gf.rewards', sum(sources, 'count') - num(gift.count)],
      ['ops.gf.rewards_used', sum(sources, 'used') - num(gift.used)],
    ]),
    {
      key: 'sources',
      title: t('ops.gf.by_source'),
      cols: [
        col('source', t('ops.type'), (r) => t(`ops.gf.source.${r.source}`)),
        col('count', t('fin.count'), (r) => r.count),
        col('used', t('ops.gf.used'), (r) => r.used),
        col('expired', t('ops.sub.expired'), (r) => r.expired),
        col('value', t('ops.gf.value'), (r) => num(r.value), true),
      ],
      rows: sources,
    },
    {
      key: 'status',
      title: t('ops.by_status'),
      cols: [col('status', t('fin.status'), (r) => t(`ops.gift_status.${r.status}`)), col('count', t('fin.count'), (r) => r.count)],
      rows: d.byStatus as R[],
    },
    {
      key: 'orders',
      title: t('ops.gf.orders'),
      cols: [
        col('createdAt', t('fin.date'), (r) => dateTime(r.createdAt)),
        col('type', t('ops.type'), (r) => t(`fin.service.${r.type}`)),
        col('title', t('ops.ev.title'), (r) => r.title),
        col('sender', t('ops.gf.sender'), (r) => r.sender),
        branch,
        col('status', t('fin.status'), (r) => t(`ops.gift_status.${r.paymentStatus === 'refunded' ? 'refunded' : r.status}`)),
        col('total', t('ops.gf.value'), (r) => num(r.total), true),
        col('claimedAt', t('ops.gf.claimed_at'), (r) => dateTime(r.claimedAt)),
      ],
      rows: orders.rows,
    },
    {
      key: 'grants',
      title: t('ops.gf.rewards'),
      cols: [
        col('createdAt', t('fin.date'), (r) => dateTime(r.createdAt)),
        col('title', t('ops.gf.rule'), (r) => r.title),
        col('customer', t('ops.customer'), (r) => r.customer),
        col('choice', t('ops.type'), (r) => t(`ops.gf.source.reward_${r.choice}`)),
        col('recipient', t('ops.gf.recipient'), (r) => r.recipientName),
        branch,
        col('used', t('ops.gf.used'), (r) => (r.used ? '✓' : r.expired ? t('ops.sub.expired') : '')),
        col('value', t('ops.gf.value'), (r) => num(r.value), true),
        col('expiresAt', t('ops.sub.ends'), (r) => date(r.expiresAt)),
      ],
      rows: grants.rows,
    },
  ]
}

function CustomerHistory({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t, i18n } = useTranslation()
  const [data, setData] = useState<{ user: R | null; rows: R[] } | null>(null)
  useEffect(() => {
    setData(null)
    if (id)
      apiGet<{ user: R | null; rows: R[] }>(`/reports/operations/customer/${id}`)
        .then(setData)
        .catch((e: Error) => message.error(e?.message || t('reports.load_failed')))
  }, [id, t])
  const section = (tt: TFunction): Section => ({
    key: 'history',
    title: `${tt('ops.history')} - ${data?.user?.name ?? ''}`,
    cols: [
      col('paidAt', tt('fin.date'), (r) => dateTime(r.paidAt)),
      col('service', tt('fin.service'), (r) => tt(`fin.service.${r.service}`)),
      col('branch', tt('fin.branch'), (r) => r.branchName || tt('fin.no_branch')),
      col('method', tt('fin.method'), (r) => tt(`fin.method.${r.method}`)),
      col('status', tt('fin.status'), (r) => tt(`fin.status.${r.status}`)),
      col('amount', tt('fin.gross'), (r) => num(r.amount), true),
      col('kept', tt('fin.paid'), (r) => num(r.kept), true),
    ],
    rows: data?.rows ?? [],
  })
  const sec = section(t)
  return (
    <Modal
      open={!!id}
      onCancel={onClose}
      width={900}
      title={sec.title}
      footer={
        <Button disabled={!data} onClick={() => exportExcel([section(i18n.getFixedT('ar'))], `customer-${id}`)}>
          {t('fin.export_excel')}
        </Button>
      }
    >
      {data?.user && (
        <p>
          {data.user.phone} {data.user.email ? `· ${data.user.email}` : ''} · {t('ops.registered_at')} {date(data.user.createdAt)}
        </p>
      )}
      <Table
        size="small"
        loading={!data}
        rowKey={(r) => String(r.id)}
        dataSource={sec.rows}
        pagination={{ pageSize: 10 }}
        scroll={{ x: true }}
        columns={sec.cols.map((c) => ({ key: c.key, title: c.title, render: (_: unknown, r: R) => cell(c, r) }))}
      />
    </Modal>
  )
}

export default function OperationsReport({ branchMode = false }: { branchMode?: boolean }) {
  const { t, i18n } = useTranslation()
  const [tab, setTab] = useState<Tab>('customers')
  const [range, setRange] = useState<[Dayjs, Dayjs]>([dayjs().startOf('month'), dayjs()])
  const [branchId, setBranchId] = useState<string>()
  const [kind, setKind] = useState<string>()
  const [method, setMethod] = useState<string>()
  const [status, setStatus] = useState<string>()
  const [branchOptions, setBranchOptions] = useState<{ label: string; value: string }[]>([])
  const [data, setData] = useState<Partial<Record<Tab, Data>>>({})
  const [loading, setLoading] = useState(false)
  const [customerId, setCustomerId] = useState<string | null>(null)

  async function load(which: Tab, k = kind, st = status) {
    setLoading(true)
    try {
      const params = new URLSearchParams({
        from: range[0].startOf('day').toISOString(),
        to: range[1].endOf('day').toISOString(),
      })
      if (branchId) params.set('branchId', branchId)
      if (k && KINDS[which]?.includes(k)) params.set('kind', k)
      if (method) params.set('method', method)
      if (st && STATUSES[which]?.values.includes(st)) params.set('status', st)
      const res = await apiGet<Data>(`/reports/operations/${which}?${params}`)
      setData((d) => ({ ...d, [which]: res }))
    } catch (e) {
      message.error((e as Error)?.message || t('reports.load_failed'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load('customers') // first load only; later loads come from Apply or a tab change
    if (branchMode) return
    type Branch = { id: string; name_ar?: string; name_en?: string }
    apiGet<Branch[] | { items?: Branch[]; branches?: Branch[] }>('/content/branches?includeInactive=true')
      .then((res) => {
        const list = Array.isArray(res) ? res : res?.items || res?.branches || []
        setBranchOptions(list.map((b) => ({ value: b.id, label: b.name_ar || b.name_en || b.id })))
      })
      .catch(() => setBranchOptions([]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function changeTab(next: string) {
    const n = next as Tab
    setTab(n)
    setKind(undefined)
    setStatus(undefined)
    load(n, '', '') // each tab reloads with the current filters; type and status are per tab
  }

  const current = data[tab]
  const ar = i18n.getFixedT('ar')
  const period = `${range[0].format('YYYY-MM-DD')} – ${range[1].format('YYYY-MM-DD')}`
  const fileName = `operations-${tab}-${range[0].format('YYYY-MM-DD')}_${range[1].format('YYYY-MM-DD')}`
  const heading = `${ar('ops.title')} - ${ar(`ops.tab.${tab}`)} ${period}`
  const secs = current ? sectionsFor(tab, current, t) : []
  const truncated = current && (current.rowsTruncated || (current.orders as Capped)?.rowsTruncated || (current.grants as Capped)?.rowsTruncated)

  return (
    <Card
      title={t('ops.title')}
      extra={
        <Space wrap>
          <DatePicker.RangePicker value={range} allowClear={false} onChange={(v) => v?.[0] && v[1] && setRange([v[0], v[1]])} />
          {!branchMode && (
            <Select
              placeholder={t('fin.branch')}
              style={{ width: 200 }}
              allowClear
              showSearch
              optionFilterProp="label"
              options={branchOptions}
              value={branchId}
              onChange={setBranchId}
            />
          )}
          {KINDS[tab] && (
            <Select
              placeholder={t('ops.type')}
              style={{ width: 150 }}
              allowClear
              value={kind}
              onChange={setKind}
              options={KINDS[tab]!.map((v) => ({ value: v, label: t(`ops.kind.${v}`) }))}
            />
          )}
          <Select
            placeholder={t('fin.method')}
            style={{ width: 150 }}
            allowClear
            value={method}
            onChange={setMethod}
            options={METHODS.map((v) => ({ value: v, label: t(`fin.method.${v}`) }))}
          />
          {STATUSES[tab] && (
            <Select
              placeholder={t('fin.status')}
              style={{ width: 150 }}
              allowClear
              value={status}
              onChange={setStatus}
              options={STATUSES[tab]!.values.map((v) => ({ value: v, label: t(`${STATUSES[tab]!.prefix}.${v}`) }))}
            />
          )}
          <Button type="primary" onClick={() => load(tab)} loading={loading}>
            {t('common.apply')}
          </Button>
          <Button disabled={!current} onClick={() => current && exportExcel(sectionsFor(tab, current, ar), fileName)}>
            {t('fin.export_excel')}
          </Button>
          <Button
            disabled={!current}
            onClick={() => current && printPdf(sectionsFor(tab, current, ar), heading, t('fin.popup_blocked'))}
          >
            {t('fin.export_pdf')}
          </Button>
        </Space>
      }
    >
      <Tabs activeKey={tab} onChange={changeTab} items={TABS.map((k) => ({ key: k, label: t(`ops.tab.${k}`) }))} />
      {tab === 'events' && <Alert style={{ marginBottom: 16 }} type="info" showIcon message={t('ops.ev.note')} />}
      {tab === 'subscriptions' && <Alert style={{ marginBottom: 16 }} type="info" showIcon message={t('ops.sub.note')} />}
      {tab === 'tickets' && <Alert style={{ marginBottom: 16 }} type="info" showIcon message={t('ops.tk.note')} />}
      {tab === 'visits' && <Alert style={{ marginBottom: 16 }} type="info" showIcon message={t('ops.vs.note')} />}
      {truncated && <Alert style={{ marginBottom: 16 }} type="info" message={t('fin.rows_truncated')} />}
      <Row gutter={[16, 16]}>
        {(secs[0]?.rows ?? []).map((r) => (
          <Col key={String(r.label)} xs={12} md={6} xl={4}>
            <Card size="small" loading={loading}>
              <Statistic
                title={String(r.label)}
                value={r.value as number | string}
                precision={r.money ? 2 : undefined}
                suffix={r.money ? t('fin.sar') : undefined}
              />
            </Card>
          </Col>
        ))}
      </Row>
      {secs.slice(1).map((sec) => (
        <Card key={sec.key} title={sec.title} size="small" style={{ marginTop: 16 }}>
          <Table
            size="small"
            rowKey={(r: R) => String(r.id ?? r.userId ?? JSON.stringify(r))}
            dataSource={sec.rows}
            pagination={sec.rows.length > 20 ? { pageSize: 20 } : false}
            scroll={{ x: true }}
            onRow={(r) => ((tab === 'customers' || tab === 'visits') && r.userId ? { onClick: () => setCustomerId(String(r.userId)), style: { cursor: 'pointer' } } : {})}
            columns={sec.cols.map((c) => ({ key: c.key, title: c.title, render: (_: unknown, r: R) => cell(c, r) }))}
          />
        </Card>
      ))}
      {tab === 'customers' && current && <Alert style={{ marginTop: 16 }} type="info" message={t('ops.history_hint')} />}
      <CustomerHistory id={customerId} onClose={() => setCustomerId(null)} />
    </Card>
  )
}
