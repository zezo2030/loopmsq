import { useEffect, useState } from 'react'
import { Alert, Button, Card, Col, DatePicker, Row, Select, Space, Statistic, Table, message } from 'antd'
import type { TFunction } from 'i18next'
import dayjs, { type Dayjs } from 'dayjs'
import { useTranslation } from 'react-i18next'
import { apiGet } from '../../api'
import { cell, exportExcel, printPdf, type ReportCol } from './reportExport'

type Totals = {
  count: number
  gross: number
  couponDiscount: number
  autoDiscount: number
  discounts: number
  paid: number
  refunded: number
  vat: number
  net: number
}
type Row = Totals & {
  id: string
  paidAt: string
  status: string
  method: string
  service: string
  branchName: string | null
}
type Report = {
  summary: Totals
  byMethod: (Totals & { method: string })[]
  byService: (Totals & { service: string })[]
  byBranch: (Totals & { branchId: string | null; branchName: string | null })[]
  rows: Row[]
  rowsTruncated: boolean
  vatRate: number
}

// Any row of any section: totals, a summary line, or a payment.
type Item = Partial<Row> & { label?: string; value?: number; branchId?: string | null }
type Col = ReportCol<Item>

const METHODS = ['apple_pay', 'mada', 'credit_card', 'debit_card', 'samsung_pay', 'wallet', 'cash', 'bank_transfer', 'other']
const SERVICES = ['ticket', 'offer', 'subscription', 'gift', 'trip', 'event', 'wallet', 'other']
const STATUSES = ['completed', 'partially_refunded', 'refunded', 'pending', 'failed']
const PAID = ['completed', 'partially_refunded', 'refunded']

function totalsCols(t: TFunction): Col[] {
  return [
    { key: 'count', title: t('fin.count'), value: (r) => r.count },
    { key: 'gross', title: t('fin.gross'), value: (r) => r.gross, money: true },
    { key: 'discounts', title: t('fin.discounts'), value: (r) => r.discounts, money: true },
    { key: 'paid', title: t('fin.paid'), value: (r) => r.paid, money: true },
    { key: 'refunded', title: t('fin.refunded'), value: (r) => r.refunded, money: true },
    { key: 'vat', title: t('fin.vat'), value: (r) => r.vat, money: true },
    { key: 'net', title: t('fin.net'), value: (r) => r.net, money: true },
  ]
}

// One definition per table feeds the screen, the Excel sheets and the printed PDF.
function sections(data: Report, t: TFunction, withBranches: boolean) {
  const s = data.summary
  const summaryRows = [
    ['fin.gross', s.gross],
    ['fin.coupon_discount', s.couponDiscount],
    ['fin.auto_discount', s.autoDiscount],
    ['fin.paid', s.paid],
    ['fin.refunded', s.refunded],
    ['fin.vat', s.vat],
    ['fin.net', s.net],
    ['fin.count', s.count],
  ].map(([k, v]) => ({ label: t(k as string), value: v }))
  const list = [
    {
      key: 'summary',
      title: t('fin.summary'),
      cols: [
        { key: 'label', title: t('fin.item'), value: (r: Item) => r.label },
        { key: 'value', title: t('fin.value'), value: (r: Item) => r.value, money: true },
      ] as Col[],
      rows: summaryRows as Item[],
    },
    {
      key: 'methods',
      title: t('fin.by_method'),
      cols: [{ key: 'method', title: t('fin.method'), value: (r: Item) => t(`fin.method.${r.method}`) }, ...totalsCols(t)],
      rows: data.byMethod as Item[],
    },
    {
      key: 'services',
      title: t('fin.by_service'),
      cols: [{ key: 'service', title: t('fin.service'), value: (r: Item) => t(`fin.service.${r.service}`) }, ...totalsCols(t)],
      rows: data.byService as Item[],
    },
  ]
  if (withBranches) {
    list.push({
      key: 'branches',
      title: t('fin.by_branch'),
      cols: [{ key: 'branch', title: t('fin.branch'), value: (r: Item) => r.branchName || t('fin.no_branch') }, ...totalsCols(t)],
      rows: [...data.byBranch, { ...s, branchName: t('fin.total'), branchId: 'total' }] as Item[],
    })
  }
  list.push({
    key: 'details',
    title: t('fin.details'),
    cols: [
      { key: 'paidAt', title: t('fin.date'), value: (r: Item) => dayjs(r.paidAt).format('YYYY-MM-DD HH:mm') },
      { key: 'id', title: t('fin.payment_id'), value: (r: Item) => r.id },
      { key: 'branch', title: t('fin.branch'), value: (r: Item) => r.branchName || t('fin.no_branch') },
      { key: 'service', title: t('fin.service'), value: (r: Item) => t(`fin.service.${r.service}`) },
      { key: 'method', title: t('fin.method'), value: (r: Item) => t(`fin.method.${r.method}`) },
      { key: 'status', title: t('fin.status'), value: (r: Item) => t(`fin.status.${r.status}`) },
      ...totalsCols(t).filter((c) => c.key !== 'count'),
    ],
    rows: data.rows as Item[],
  })
  return list
}

export default function FinancialReport({ branchMode = false }: { branchMode?: boolean }) {
  const { t, i18n } = useTranslation()
  const [range, setRange] = useState<[Dayjs, Dayjs]>([dayjs().startOf('month'), dayjs()])
  const [branchId, setBranchId] = useState<string>()
  const [service, setService] = useState<string>()
  const [method, setMethod] = useState<string>()
  const [statuses, setStatuses] = useState<string[]>(PAID)
  const [branchOptions, setBranchOptions] = useState<{ label: string; value: string }[]>([])
  const [data, setData] = useState<Report | null>(null)
  const [loading, setLoading] = useState(false)

  async function load() {
    setLoading(true)
    try {
      const params = new URLSearchParams({
        from: range[0].startOf('day').toISOString(),
        to: range[1].endOf('day').toISOString(),
      })
      if (branchId) params.set('branchId', branchId)
      if (service) params.set('service', service)
      if (method) params.set('method', method)
      if (statuses.length) params.set('status', statuses.join(','))
      setData(await apiGet<Report>(`/reports/financial?${params}`))
    } catch (e) {
      message.error((e as Error)?.message || t('reports.load_failed'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load() // first load only; later loads come from the Apply button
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

  // Exports are always Arabic, whatever the screen language.
  const ar = i18n.getFixedT('ar')
  const fileName = `financial-${range[0].format('YYYY-MM-DD')}_${range[1].format('YYYY-MM-DD')}`
  const heading = `${ar('fin.title')} ${range[0].format('YYYY-MM-DD')} – ${range[1].format('YYYY-MM-DD')}`
  const s = data?.summary

  return (
    <Card
      title={t('fin.title')}
      extra={
        <Space wrap>
          <DatePicker.RangePicker
            value={range}
            allowClear={false}
            onChange={(v) => v?.[0] && v[1] && setRange([v[0], v[1]])}
          />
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
          <Select
            placeholder={t('fin.service')}
            style={{ width: 140 }}
            allowClear
            value={service}
            onChange={setService}
            options={SERVICES.map((v) => ({ value: v, label: t(`fin.service.${v}`) }))}
          />
          <Select
            placeholder={t('fin.method')}
            style={{ width: 150 }}
            allowClear
            value={method}
            onChange={setMethod}
            options={METHODS.map((v) => ({ value: v, label: t(`fin.method.${v}`) }))}
          />
          <Select
            mode="multiple"
            placeholder={t('fin.status')}
            style={{ minWidth: 200 }}
            maxTagCount="responsive"
            value={statuses}
            onChange={setStatuses}
            options={STATUSES.map((v) => ({ value: v, label: t(`fin.status.${v}`) }))}
          />
          <Button type="primary" onClick={load} loading={loading}>
            {t('common.apply')}
          </Button>
          <Button disabled={!data} onClick={() => data && exportExcel(sections(data, ar, !branchMode), fileName)}>
            {t('fin.export_excel')}
          </Button>
          <Button disabled={!data} onClick={() => data && printPdf(sections(data, ar, !branchMode), heading, t('fin.popup_blocked'))}>
            {t('fin.export_pdf')}
          </Button>
        </Space>
      }
    >
      <Row gutter={[16, 16]}>
        {(
          [
            ['fin.gross', s?.gross],
            ['fin.coupon_discount', s?.couponDiscount],
            ['fin.auto_discount', s?.autoDiscount],
            ['fin.paid', s?.paid],
            ['fin.refunded', s?.refunded],
            ['fin.vat', s?.vat],
            ['fin.net', s?.net],
          ] as const
        ).map(([k, v]) => (
          <Col key={k} xs={12} md={6} xl={3}>
            <Card size="small" loading={loading}>
              <Statistic title={t(k)} value={v ?? 0} precision={2} suffix={t('fin.sar')} />
            </Card>
          </Col>
        ))}
        <Col xs={12} md={6} xl={3}>
          <Card size="small" loading={loading}>
            <Statistic title={t('fin.count')} value={s?.count ?? 0} />
          </Card>
        </Col>
      </Row>
      {data?.rowsTruncated && <Alert style={{ marginTop: 16 }} type="info" message={t('fin.rows_truncated')} />}
      <Alert style={{ marginTop: 16 }} type="warning" showIcon message={t('fin.vat_note', { rate: data?.vatRate ?? 15 })} />
      {data &&
        sections(data, t, !branchMode)
          .filter((sec) => sec.key !== 'summary')
          .map((sec) => (
            <Card key={sec.key} title={sec.title} size="small" style={{ marginTop: 16 }}>
              <Table
                size="small"
                rowKey={(r: Item) => r.id || r.method || r.service || r.branchId || r.label || 'none'}
                dataSource={sec.rows}
                pagination={sec.key === 'details' ? { pageSize: 20 } : false}
                scroll={{ x: true }}
                columns={sec.cols.map((c) => ({ key: c.key, title: c.title, render: (_: unknown, r: Item) => cell(c, r) }))}
              />
            </Card>
          ))}
    </Card>
  )
}
