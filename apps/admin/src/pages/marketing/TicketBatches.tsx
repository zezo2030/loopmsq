import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Button, Card, Col, DatePicker, Drawer, Form, Input, InputNumber, Modal, Row, Select,
  Space, Statistic, Table, Tag, Typography, Upload, message,
} from 'antd'
import { DownloadOutlined, UploadOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import * as XLSX from 'xlsx'
import { apiGet, apiPost } from '../../api'
import { isValidSaudiMobileDigits } from '../../shared/phone'

type Batch = {
  id: string
  name: string
  branchName: string
  durationHours: number
  offerTitle: string | null
  expiresAt?: string | null
  status: 'processing' | 'completed'
  total: number
  issued: number
  used: number
  createdAt: string
}

type Row = { line: number; name: string; phone: string; state: 'valid' | 'invalid' | 'duplicate' }

type Report = {
  batch: { name: string; branchName: string; status: string; expiresAt?: string | null }
  total: number
  pending: number
  issued: number
  failed: number
  registered: number
  messages: Record<'queued' | 'sent' | 'delivered' | 'read' | 'failed', number>
  used: number
  usedByBranch: Record<string, number>
  recipients: {
    id: string
    name: string | null
    phoneMasked: string
    status: 'pending' | 'issued' | 'failed'
    error: string | null
    registered: boolean
    messageStatus: string | null
    ticketStatus: string | null
    scannedAt: string | null
  }[]
}

const MSG_COLOR: Record<string, string> = { queued: 'default', sent: 'blue', delivered: 'cyan', read: 'green', failed: 'red' }

/** 05xxxxxxxx, +9665xxxxxxxx, Arabic digits… → the 9 local digits, or null. */
function saudiDigits(raw: string): string | null {
  let d = raw.replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).replace(/\D/g, '')
  d = d.replace(/^(00966|966|0)/, '')
  return isValidSaudiMobileDigits(d) ? d : null
}

/** First sheet: column A name, column B phone; a header row is skipped. */
async function readRows(file: File): Promise<Row[]> {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', raw: false })
  const sheet = wb.Sheets[wb.SheetNames[0]]
  const cells = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })
  const seen = new Set<string>()
  const rows: Row[] = []
  cells.forEach((c, i) => {
    const name = String(c[0] ?? '').trim()
    const phone = String(c[1] ?? '').trim()
    if (!name && !phone) return
    if (i === 0 && !/\d/.test(phone)) return
    const d = saudiDigits(phone)
    const state = !d ? 'invalid' : seen.has(d) ? 'duplicate' : 'valid'
    if (d) seen.add(d)
    rows.push({ line: i + 1, name, phone, state })
  })
  return rows
}

function downloadTemplate() {
  const ws = XLSX.utils.aoa_to_sheet([['الاسم', 'الجوال'], ['محمد', '0501234567']])
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, 'tickets')
  XLSX.writeFile(wb, 'free-tickets-template.xlsx')
}

export default function TicketBatches() {
  const { t } = useTranslation()
  const [creating, setCreating] = useState(false)
  const [reporting, setReporting] = useState<Batch | null>(null)
  const { data, isLoading, refetch } = useQuery<Batch[]>({ queryKey: ['ticket-batches'], queryFn: () => apiGet('/admin/ticket-batches') })

  return (
    <div className="page-container" style={{ padding: 24 }}>
      <Typography.Title level={4}>{t('ticket_batches.title')}</Typography.Title>
      <Typography.Paragraph type="secondary">{t('ticket_batches.hint')}</Typography.Paragraph>
      <Space style={{ marginBottom: 16 }}>
        <Button type="primary" onClick={() => setCreating(true)}>{t('ticket_batches.new')}</Button>
        <Button onClick={() => refetch()}>{t('ticket_batches.refresh')}</Button>
      </Space>
      <Table
        rowKey="id"
        loading={isLoading}
        dataSource={data || []}
        columns={[
          { title: t('ticket_batches.name'), dataIndex: 'name' },
          { title: t('ticket_batches.branch'), dataIndex: 'branchName' },
          { title: t('ticket_batches.type'), dataIndex: 'offerTitle', render: (v: string | null) => v || t('ticket_batches.type_hall') },
          { title: t('ticket_batches.duration'), dataIndex: 'durationHours', render: (v: number) => v || '—' },
          { title: t('ticket_batches.expires_at'), dataIndex: 'expiresAt', render: (v?: string | null) => (v ? dayjs(v).format('YYYY-MM-DD') : '—') },
          { title: t('ticket_batches.status'), dataIndex: 'status', render: (v: string) => <Tag color={v === 'completed' ? 'green' : 'blue'}>{t(`ticket_batches.status_${v}`)}</Tag> },
          { title: t('ticket_batches.issued'), render: (_: unknown, r: Batch) => `${r.issued} / ${r.total}` },
          { title: t('ticket_batches.used'), dataIndex: 'used' },
          { title: t('ticket_batches.created_at'), dataIndex: 'createdAt', render: (v: string) => dayjs(v).format('YYYY-MM-DD HH:mm') },
          { title: '', render: (_: unknown, r: Batch) => <Button size="small" onClick={() => setReporting(r)}>{t('ticket_batches.report')}</Button> },
        ]}
      />
      {creating && <CreateModal onClose={() => setCreating(false)} />}
      {reporting && <ReportDrawer batch={reporting} onClose={() => setReporting(null)} />}
    </div>
  )
}

function CreateModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [form] = Form.useForm()
  const [rows, setRows] = useState<Row[]>([])
  const [fileName, setFileName] = useState('')
  const { data: branches } = useQuery<any[]>({
    queryKey: ['branches', 'for-select'],
    queryFn: async () => {
      const res = await apiGet<any>('/content/branches?includeInactive=true')
      return Array.isArray(res) ? res : res.items || res.branches || []
    },
  })
  const branchId = Form.useWatch('branchId', form)
  const offerProductId = Form.useWatch('offerProductId', form)
  const { data: offers } = useQuery<{ offers?: { id: string; title: string }[] }>({
    queryKey: ['ticket-batches:offers', branchId],
    enabled: !!branchId,
    queryFn: () => apiGet(`/admin/offer-products?branchId=${branchId}&isActive=true&status=active&limit=500`),
  })
  const counts = useMemo(() => ({
    valid: rows.filter((r) => r.state === 'valid').length,
    invalid: rows.filter((r) => r.state === 'invalid').length,
    duplicate: rows.filter((r) => r.state === 'duplicate').length,
  }), [rows])

  const create = useMutation({
    mutationFn: (v: any) => apiPost<{ summary: { valid: number } }>('/admin/ticket-batches', {
      name: v.name,
      branchId: v.branchId,
      offerProductId: v.offerProductId || undefined,
      durationHours: v.offerProductId ? undefined : v.durationHours,
      expiresAt: v.expiresAt ? v.expiresAt.endOf('day').toISOString() : undefined,
      // Errors and duplicates are dropped here; the API checks again.
      recipients: rows.filter((r) => r.state === 'valid').map((r) => ({ name: r.name || undefined, phone: r.phone })),
    }),
    onSuccess: (res) => {
      message.success(t('ticket_batches.created', { count: res.summary.valid }))
      qc.invalidateQueries({ queryKey: ['ticket-batches'] })
      onClose()
    },
    onError: (e: any) => message.error(e?.message || t('ticket_batches.create_failed')),
  })

  const approve = () =>
    form.validateFields().then((v) => {
      if (!counts.valid) return message.error(t('ticket_batches.no_valid'))
      Modal.confirm({
        title: t('ticket_batches.confirm', { count: counts.valid }),
        content: t('ticket_batches.confirm_hint'),
        onOk: () => create.mutateAsync(v),
      })
    })

  return (
    <Modal
      title={t('ticket_batches.new')}
      open
      width={820}
      onCancel={onClose}
      footer={[
        <Button key="c" onClick={onClose}>{t('ticket_batches.cancel')}</Button>,
        <Button key="ok" type="primary" loading={create.isPending} disabled={!counts.valid} onClick={approve}>
          {t('ticket_batches.approve', { count: counts.valid })}
        </Button>,
      ]}
    >
      <Form form={form} layout="vertical" initialValues={{ durationHours: 2 }}>
        <Row gutter={12}>
          <Col span={12}>
            <Form.Item name="name" label={t('ticket_batches.name')} rules={[{ required: true }]}>
              <Input maxLength={150} />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="branchId" label={t('ticket_batches.branch')} rules={[{ required: true }]}>
              <Select
                showSearch
                optionFilterProp="label"
                onChange={() => form.setFieldValue('offerProductId', undefined)}
                options={(branches || []).map((b: any) => ({ value: b.id, label: b.name_ar || b.name_en || b.name }))}
              />
            </Form.Item>
          </Col>
          <Col span={12}>
            <Form.Item name="offerProductId" label={t('ticket_batches.type')} extra={t('ticket_batches.type_hint')}>
              <Select
                allowClear
                showSearch
                optionFilterProp="label"
                disabled={!branchId}
                placeholder={t('ticket_batches.type_hall')}
                options={(offers?.offers || []).map((o) => ({ value: o.id, label: o.title }))}
              />
            </Form.Item>
          </Col>
          {!offerProductId && (
            <Col span={12}>
              <Form.Item name="durationHours" label={t('ticket_batches.duration')} rules={[{ required: true }]} extra={t('ticket_batches.duration_hint')}>
                <InputNumber min={1} max={12} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          )}
          <Col span={12}>
            <Form.Item name="expiresAt" label={t('ticket_batches.expires_at')} extra={t('ticket_batches.expires_hint')}>
              <DatePicker style={{ width: '100%' }} disabledDate={(d) => d.isBefore(dayjs(), 'day')} />
            </Form.Item>
          </Col>
        </Row>
        <Form.Item label={t('ticket_batches.file')} extra={t('ticket_batches.file_hint')}>
          <Space wrap>
            <Button icon={<DownloadOutlined />} onClick={downloadTemplate}>{t('ticket_batches.template')}</Button>
            <Upload
              accept=".xlsx,.xls,.csv"
              showUploadList={false}
              beforeUpload={(file) => {
                readRows(file)
                  .then((r) => { setRows(r); setFileName(file.name) })
                  .catch(() => message.error(t('ticket_batches.file_error')))
                return false
              }}
            >
              <Button icon={<UploadOutlined />}>{fileName || t('ticket_batches.choose_file')}</Button>
            </Upload>
          </Space>
        </Form.Item>
      </Form>
      {rows.length > 0 && (
        <>
          <Space style={{ marginBottom: 8 }}>
            <Tag color="green">{t('ticket_batches.valid')}: {counts.valid}</Tag>
            <Tag color="red">{t('ticket_batches.invalid')}: {counts.invalid}</Tag>
            <Tag color="orange">{t('ticket_batches.duplicate')}: {counts.duplicate}</Tag>
          </Space>
          {(counts.invalid > 0 || counts.duplicate > 0) && (
            <Alert type="warning" showIcon style={{ marginBottom: 8 }} message={t('ticket_batches.skipped_hint')} />
          )}
          <Table
            rowKey="line"
            size="small"
            dataSource={[...rows].sort((a, b) => Number(a.state === 'valid') - Number(b.state === 'valid'))}
            pagination={{ pageSize: 10 }}
            columns={[
              { title: '#', dataIndex: 'line', width: 60 },
              { title: t('ticket_batches.name'), dataIndex: 'name', render: (v: string) => v || '—' },
              { title: t('ticket_batches.phone'), dataIndex: 'phone', render: (v: string) => <span dir="ltr">{v || '—'}</span> },
              {
                title: t('ticket_batches.check'),
                dataIndex: 'state',
                render: (v: Row['state']) => <Tag color={v === 'valid' ? 'green' : v === 'invalid' ? 'red' : 'orange'}>{t(`ticket_batches.${v}`)}</Tag>,
              },
            ]}
          />
        </>
      )}
    </Modal>
  )
}

function ReportDrawer({ batch, onClose }: { batch: Batch; onClose: () => void }) {
  const { t } = useTranslation()
  const { data: r, refetch, isLoading } = useQuery<Report>({
    queryKey: ['ticket-batch-report', batch.id],
    queryFn: () => apiGet(`/admin/ticket-batches/${batch.id}/report`),
  })
  return (
    <Drawer
      title={`${t('ticket_batches.report')} — ${batch.name}`}
      open
      width={860}
      onClose={onClose}
      extra={<Button onClick={() => refetch()}>{t('ticket_batches.refresh')}</Button>}
    >
      {r && (
        <Row gutter={[12, 12]}>
          <Col span={6}><Card><Statistic title={t('ticket_batches.issued')} value={`${r.issued} / ${r.total}`} /></Card></Col>
          <Col span={6}><Card><Statistic title={t('ticket_batches.failed')} value={r.failed} valueStyle={{ color: r.failed ? '#cf1322' : undefined }} /></Card></Col>
          <Col span={6}><Card><Statistic title={t('ticket_batches.pending')} value={r.pending} /></Card></Col>
          <Col span={6}><Card><Statistic title={t('ticket_batches.registered')} value={r.registered} /></Card></Col>
          <Col span={6}><Card><Statistic title={t('ticket_batches.msg_sent')} value={r.messages.sent} /></Card></Col>
          <Col span={6}><Card><Statistic title={t('ticket_batches.msg_delivered_read')} value={`${r.messages.delivered} / ${r.messages.read}`} /></Card></Col>
          <Col span={6}><Card><Statistic title={t('ticket_batches.msg_failed')} value={r.messages.failed} valueStyle={{ color: r.messages.failed ? '#cf1322' : undefined }} /></Card></Col>
          <Col span={6}><Card><Statistic title={t('ticket_batches.used')} value={r.used} /></Card></Col>
          {Object.entries(r.usedByBranch).map(([branch, n]) => (
            <Col span={8} key={branch}><Card size="small"><Statistic title={`${t('ticket_batches.used_in')} ${branch}`} value={n} /></Card></Col>
          ))}
        </Row>
      )}
      <Table
        style={{ marginTop: 16 }}
        rowKey="id"
        size="small"
        loading={isLoading}
        dataSource={r?.recipients || []}
        pagination={{ pageSize: 20 }}
        columns={[
          { title: t('ticket_batches.name'), dataIndex: 'name', render: (v: string | null) => v || '—' },
          { title: t('ticket_batches.phone'), dataIndex: 'phoneMasked', render: (v: string) => <span dir="ltr">{v}</span> },
          {
            title: t('ticket_batches.ticket'),
            dataIndex: 'status',
            render: (v: string, row: Report['recipients'][number]) => (
              <Tag color={v === 'issued' ? 'green' : v === 'failed' ? 'red' : 'default'} title={row.error || undefined}>{t(`ticket_batches.r_${v}`)}</Tag>
            ),
          },
          { title: t('ticket_batches.message'), dataIndex: 'messageStatus', render: (v: string | null) => (v ? <Tag color={MSG_COLOR[v]}>{t(`settings.wa_status_${v}`)}</Tag> : '—') },
          { title: t('ticket_batches.registered'), dataIndex: 'registered', render: (v: boolean) => (v ? t('ticket_batches.yes') : t('ticket_batches.no')) },
          { title: t('ticket_batches.used'), dataIndex: 'scannedAt', render: (v: string | null, row: Report['recipients'][number]) => (row.ticketStatus === 'used' && v ? dayjs(v).format('YYYY-MM-DD HH:mm') : '—') },
        ]}
      />
    </Drawer>
  )
}
