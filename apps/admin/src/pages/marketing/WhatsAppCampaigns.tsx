import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Button, Card, Col, DatePicker, Descriptions, Drawer, Form, Image, InputNumber, Modal, Radio, Row, Select,
  Space, Statistic, Switch, Table, Tag, Typography, Upload, message,
} from 'antd'
import { UploadOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import * as XLSX from 'xlsx'
import { apiGet, apiPatch, apiPost } from '../../api'
import { resolveFileUrlWithBust } from '../../shared/url'
import type { WhatsAppMessageRow } from '../../shared/api'

type Campaign = {
  id: string
  code: string
  discountType: 'percentage' | 'fixed'
  discountValue: number
  maxDiscountAmount?: number | null
  branchId?: string | null
  branchIds?: string[] | null
  productTypes?: string[] | null
  productIds?: string[] | null
  endsAt?: string | null
  perUserLimit?: number | null
  campaignRule?: 'new_signup' | 'first_booking' | null
  openCode: boolean
  imageUrl?: string | null
  isActive: boolean
  sentAt?: string | null
}

type SendSummary = { received: number; valid: number; invalid: number; duplicates: number; alreadyListed: number; queued: number }

type Report = {
  targeted: number
  sent: number
  failed: number
  messages: Record<'queued' | 'sent' | 'delivered' | 'read' | 'failed', number>
  downloads: number
  uses: number
  users: number
  listedUses: number
  codeOnlyUses: number
  discount: number
  gross: number
  sales: number
}

const PRODUCT_TYPES = ['ticket', 'offer', 'subscription', 'event', 'trip']
const STATUS_COLOR: Record<string, string> = { queued: 'default', sent: 'blue', delivered: 'cyan', read: 'green', failed: 'red' }
const SAUDI_MOBILE = /^(?:\+?20|0020|0)?1[0125]\d{8}$/

/** Every cell of the first sheet that looks like a phone number (Excel or CSV). */
async function readPhones(file: File): Promise<string[]> {
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', raw: false })
  const sheet = wb.Sheets[wb.SheetNames[0]]
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })
  return rows.flat().map((v) => String(v ?? '').trim()).filter((v) => /\d{6,}/.test(v.replace(/[\s\-()]/g, '')))
}

/** Same rule as the API: Saudi mobiles only, compared on their last 9 digits. */
function checkPhones(phones: string[]) {
  const seen = new Set<string>()
  let invalid = 0
  let duplicates = 0
  for (const p of phones) {
    const digits = p.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[\s\-().]/g, '')
    if (!SAUDI_MOBILE.test(digits)) { invalid++; continue }
    const key = digits.slice(-10)
    if (seen.has(key)) duplicates++
    else seen.add(key)
  }
  return { valid: seen.size, invalid, duplicates }
}

export default function WhatsAppCampaigns() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [form] = Form.useForm()
  const [editing, setEditing] = useState<Campaign | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [sending, setSending] = useState<Campaign | null>(null)
  const [reporting, setReporting] = useState<Campaign | null>(null)

  const { data, isLoading } = useQuery<Campaign[]>({ queryKey: ['wa-campaigns'], queryFn: () => apiGet('/admin/whatsapp-campaigns') })
  const { data: branches } = useQuery<{ id: string; name_ar?: string; name_en?: string }[]>({
    queryKey: ['branches:min'],
    queryFn: async () => {
      const res = await apiGet<any>('/content/branches?includeInactive=true')
      return Array.isArray(res) ? res : (res.items || res.branches || [])
    },
  })
  const { data: products } = useQuery<{ value: string; label: string }[]>({
    queryKey: ['coupons:products', undefined],
    enabled: formOpen,
    queryFn: async () => {
      const [offers, plans] = await Promise.all([
        apiGet<{ offers?: { id: string; title: string }[]; ticketOffers?: { id: string; title: string }[]; hoursOffers?: { id: string; title: string }[] }>('/admin/offer-products?limit=500'),
        apiGet<{ plans?: { id: string; title: string }[] }>('/admin/subscription-plans?limit=500'),
      ])
      const list = offers?.offers || [...(offers?.ticketOffers || []), ...(offers?.hoursOffers || [])]
      return [
        ...list.map((o) => ({ value: o.id, label: `${t('coupons.pt_offer')}: ${o.title}` })),
        ...(plans?.plans || []).map((p) => ({ value: p.id, label: `${t('coupons.pt_subscription')}: ${p.title}` })),
      ]
    },
  })

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => editing
      ? apiPatch(`/admin/coupons/${editing.id}`, body)
      : apiPost('/admin/whatsapp-campaigns', body),
    onSuccess: () => {
      message.success(t('wa_campaigns.saved'))
      qc.invalidateQueries({ queryKey: ['wa-campaigns'] })
      setFormOpen(false)
      setEditing(null)
    },
    onError: (e: any) => message.error(e?.message || t('wa_campaigns.save_failed')),
  })

  const branchName = (id: string) => {
    const b = branches?.find((x) => x.id === id)
    return b?.name_ar || b?.name_en || id
  }
  const discountLabel = (c: Campaign) => c.discountType === 'percentage' ? `${Number(c.discountValue)}%` : `${Number(c.discountValue)} ${t('wa_campaigns.sar')}`

  const openForm = (c: Campaign | null) => {
    setEditing(c)
    form.resetFields()
    if (c) {
      const ids = c.branchIds?.length ? c.branchIds : (c.branchId ? [c.branchId] : [])
      form.setFieldsValue({
        ...c,
        allBranches: !ids.length,
        branchIds: ids,
        productTypes: c.productTypes || [],
        productIds: c.productIds || [],
        campaignRule: c.campaignRule || 'none',
        endsAt: c.endsAt ? dayjs(c.endsAt) : null,
      })
    }
    setFormOpen(true)
  }

  const submit = () => form.validateFields().then((v) => {
    save.mutate({
      discountType: v.discountType,
      discountValue: Number(v.discountValue),
      maxDiscountAmount: v.maxDiscountAmount ?? undefined,
      branchIds: v.allBranches ? [] : v.branchIds,
      productTypes: v.productTypes || [],
      productIds: v.productIds || [],
      endsAt: v.endsAt ? v.endsAt.toISOString() : undefined,
      perUserLimit: v.perUserLimit ?? undefined,
      campaignRule: v.campaignRule === 'none' ? null : v.campaignRule,
      openCode: !!v.openCode,
      imageUrl: v.imageUrl,
      isActive: v.isActive ?? true,
    })
  })

  const columns = [
    { title: t('coupons.code'), dataIndex: 'code', render: (v: string) => <Typography.Text copyable code>{v}</Typography.Text> },
    { title: t('wa_campaigns.discount'), render: (_: unknown, r: Campaign) => discountLabel(r) },
    {
      title: t('coupons.branches'),
      render: (_: unknown, r: Campaign) => {
        const ids = r.branchIds?.length ? r.branchIds : (r.branchId ? [r.branchId] : [])
        return ids.length ? ids.map(branchName).join('، ') : t('coupons.all_branches')
      },
    },
    { title: t('wa_campaigns.ends_at'), dataIndex: 'endsAt', render: (v?: string | null) => v ? dayjs(v).format('YYYY-MM-DD') : '—' },
    { title: t('wa_campaigns.rule'), dataIndex: 'campaignRule', render: (v?: string | null) => t(`wa_campaigns.rule_${v || 'none'}`) },
    { title: t('wa_campaigns.open_code'), dataIndex: 'openCode', render: (v: boolean) => v ? t('coupons.yes') : t('coupons.no') },
    { title: t('wa_campaigns.sent_at'), dataIndex: 'sentAt', render: (v?: string | null) => v ? dayjs(v).format('YYYY-MM-DD HH:mm') : <Tag>{t('wa_campaigns.not_sent')}</Tag> },
    {
      title: t('coupons.actions'),
      render: (_: unknown, r: Campaign) => (
        <Space>
          <Button size="small" type="primary" onClick={() => setSending(r)}>{t('wa_campaigns.send')}</Button>
          <Button size="small" onClick={() => setReporting(r)}>{t('wa_campaigns.report')}</Button>
          <Button size="small" onClick={() => openForm(r)}>{t('coupons.edit')}</Button>
        </Space>
      ),
    },
  ]

  return (
    <div>
      <Typography.Title level={4}>{t('wa_campaigns.title')}</Typography.Title>
      <Typography.Paragraph type="secondary">{t('wa_campaigns.hint')}</Typography.Paragraph>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 16 }}>
        <Button type="primary" onClick={() => openForm(null)}>{t('wa_campaigns.new')}</Button>
      </div>
      <Table rowKey="id" loading={isLoading} dataSource={data || []} columns={columns} />

      <Modal
        title={editing ? t('wa_campaigns.edit') : t('wa_campaigns.new')}
        open={formOpen}
        onCancel={() => { setFormOpen(false); setEditing(null) }}
        onOk={submit}
        confirmLoading={save.isPending}
        width={640}
      >
        {!editing && <Alert type="info" showIcon style={{ marginBottom: 12 }} message={t('wa_campaigns.code_generated')} />}
        <Form
          form={form}
          layout="vertical"
          initialValues={{ discountType: 'percentage', allBranches: true, perUserLimit: 1, campaignRule: 'none', openCode: false, isActive: true }}
        >
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="discountType" label={t('coupons.discount_type')} rules={[{ required: true }]}>
                <Select options={[{ value: 'percentage', label: t('coupons.percentage') }, { value: 'fixed', label: t('coupons.fixed') }]} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="discountValue" label={t('coupons.discount_value')} rules={[{ required: true }]}>
                <InputNumber min={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="allBranches" label={t('coupons.all_branches')} valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(a, b) => a.allBranches !== b.allBranches}>
            {({ getFieldValue }) => getFieldValue('allBranches') ? null : (
              <Form.Item name="branchIds" label={t('coupons.branches')} rules={[{ required: true }]}>
                <Select mode="multiple" options={(branches || []).map((b) => ({ value: b.id, label: b.name_ar || b.name_en }))} />
              </Form.Item>
            )}
          </Form.Item>
          <Form.Item name="productTypes" label={t('coupons.product_types')} extra={t('coupons.product_types_hint')}>
            <Select mode="multiple" allowClear options={PRODUCT_TYPES.map((v) => ({ value: v, label: t(`coupons.pt_${v}`) }))} />
          </Form.Item>
          <Form.Item name="productIds" label={t('coupons.products')} extra={t('coupons.products_hint')}>
            <Select mode="multiple" allowClear optionFilterProp="label" options={products || []} />
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="endsAt" label={t('wa_campaigns.ends_at')}>
                <DatePicker showTime style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="perUserLimit" label={t('coupons.per_user_limit')} extra={t('coupons.limit_hint')}>
                <InputNumber min={1} precision={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="campaignRule" label={t('wa_campaigns.rule')}>
            <Select options={['none', 'new_signup', 'first_booking'].map((v) => ({ value: v, label: t(`wa_campaigns.rule_${v}`) }))} />
          </Form.Item>
          <Form.Item name="openCode" label={t('wa_campaigns.open_code')} valuePropName="checked" extra={t('wa_campaigns.open_code_hint')}>
            <Switch />
          </Form.Item>
          <Form.Item label={t('wa_campaigns.image')} required extra={t('wa_campaigns.image_hint')}>
            <Space direction="vertical">
              <Form.Item noStyle shouldUpdate={(a, b) => a.imageUrl !== b.imageUrl}>
                {({ getFieldValue }) => getFieldValue('imageUrl')
                  ? <Image src={resolveFileUrlWithBust(getFieldValue('imageUrl'))} width={200} style={{ borderRadius: 8 }} />
                  : null}
              </Form.Item>
              <Upload
                accept="image/jpeg,image/png"
                showUploadList={false}
                beforeUpload={(file) => {
                  const fd = new FormData()
                  fd.append('file', file)
                  apiPost<{ imageUrl: string }>('/admin/banners/upload', fd)
                    .then((res) => form.setFieldsValue({ imageUrl: res.imageUrl }))
                    .catch(() => message.error(t('banners.upload_failed')))
                  return false
                }}
              >
                <Button icon={<UploadOutlined />}>{t('banners.upload_image')}</Button>
              </Upload>
            </Space>
          </Form.Item>
          <Form.Item name="imageUrl" hidden rules={[{ required: true, message: t('wa_campaigns.image_required') }]}>
            <input />
          </Form.Item>
          <Form.Item name="isActive" label={t('coupons.active')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      {sending && <SendModal campaign={sending} onClose={() => { setSending(null); qc.invalidateQueries({ queryKey: ['wa-campaigns'] }) }} />}
      {reporting && <ReportDrawer campaign={reporting} onClose={() => setReporting(null)} />}
    </div>
  )
}

function SendModal({ campaign, onClose }: { campaign: Campaign; onClose: () => void }) {
  const { t } = useTranslation()
  const [audience, setAudience] = useState<'upload' | 'branch_customers'>('upload')
  const [template, setTemplate] = useState<'campaign' | 'offer'>('campaign')
  const [phones, setPhones] = useState<string[]>([])
  const [fileName, setFileName] = useState<string>()
  const [checked, setChecked] = useState<SendSummary | null>(null)
  const [result, setResult] = useState<SendSummary | null>(null)
  const local = phones.length ? checkPhones(phones) : null

  const run = useMutation({
    mutationFn: (dryRun: boolean) => apiPost<SendSummary>(`/admin/whatsapp-campaigns/${campaign.id}/send`, {
      audience,
      template,
      dryRun,
      ...(audience === 'upload' ? { phones } : {}),
    }),
    onSuccess: (res, dryRun) => { if (dryRun) setChecked(res); else setResult(res) },
    onError: (e: any) => message.error(e?.message || t('wa_campaigns.send_failed')),
  })

  const canRun = audience === 'branch_customers' || phones.length > 0

  return (
    <Modal
      title={`${t('wa_campaigns.send')} — ${campaign.code}`}
      open
      onCancel={onClose}
      footer={result ? <Button type="primary" onClick={onClose}>{t('wa_campaigns.close')}</Button> : (
        <Space>
          <Button onClick={() => run.mutate(true)} disabled={!canRun} loading={run.isPending && run.variables === true}>{t('wa_campaigns.check')}</Button>
          <Button
            type="primary"
            disabled={!canRun || !checked}
            loading={run.isPending && run.variables === false}
            onClick={() => Modal.confirm({
              title: t('wa_campaigns.confirm_send', { count: checked ? checked.valid - checked.alreadyListed : 0 }),
              onOk: () => run.mutateAsync(false),
            })}
          >
            {t('wa_campaigns.send_now')}
          </Button>
        </Space>
      )}
    >
      {!campaign.imageUrl && <Alert type="error" showIcon style={{ marginBottom: 12 }} message={t('wa_campaigns.image_required')} />}
      <Form layout="vertical">
        <Form.Item label={t('wa_campaigns.audience')}>
          <Radio.Group value={audience} onChange={(e) => { setAudience(e.target.value); setChecked(null) }}>
            <Space direction="vertical">
              <Radio value="upload">{t('wa_campaigns.aud_upload')}</Radio>
              <Radio value="branch_customers">{t('wa_campaigns.aud_branch_customers')}</Radio>
            </Space>
          </Radio.Group>
        </Form.Item>
        {audience === 'upload' && (
          <Form.Item label={t('wa_campaigns.file')} extra={t('wa_campaigns.file_hint')}>
            <Upload
              accept=".xlsx,.xls,.csv"
              showUploadList={false}
              beforeUpload={(file) => {
                readPhones(file)
                  .then((list) => { setPhones(list); setFileName(file.name); setChecked(null) })
                  .catch(() => message.error(t('wa_campaigns.file_error')))
                return false
              }}
            >
              <Button icon={<UploadOutlined />}>{fileName || t('wa_campaigns.choose_file')}</Button>
            </Upload>
            {local && (
              <div style={{ marginTop: 8 }}>
                <Tag color="green">{t('wa_campaigns.valid')}: {local.valid}</Tag>
                <Tag color="red">{t('wa_campaigns.invalid')}: {local.invalid}</Tag>
                <Tag color="orange">{t('wa_campaigns.duplicates')}: {local.duplicates}</Tag>
              </div>
            )}
          </Form.Item>
        )}
        {audience === 'branch_customers' && <Alert type="info" showIcon style={{ marginBottom: 12 }} message={t('wa_campaigns.branch_customers_hint')} />}
        <Form.Item label={t('wa_campaigns.template')}>
          <Select
            value={template}
            onChange={setTemplate}
            options={[
              { value: 'campaign', label: t('wa_campaigns.tpl_campaign') },
              { value: 'offer', label: t('wa_campaigns.tpl_offer') },
            ]}
          />
        </Form.Item>
      </Form>
      {(result || checked) && (
        <Descriptions bordered size="small" column={2} title={result ? t('wa_campaigns.sent_result') : t('wa_campaigns.check_result')}>
          <Descriptions.Item label={t('wa_campaigns.received')}>{(result || checked)!.received}</Descriptions.Item>
          <Descriptions.Item label={t('wa_campaigns.valid')}>{(result || checked)!.valid}</Descriptions.Item>
          <Descriptions.Item label={t('wa_campaigns.invalid')}>{(result || checked)!.invalid}</Descriptions.Item>
          <Descriptions.Item label={t('wa_campaigns.duplicates')}>{(result || checked)!.duplicates}</Descriptions.Item>
          <Descriptions.Item label={t('wa_campaigns.already_listed')}>{(result || checked)!.alreadyListed}</Descriptions.Item>
          {result && <Descriptions.Item label={t('wa_campaigns.queued')}>{result.queued}</Descriptions.Item>}
        </Descriptions>
      )}
    </Modal>
  )
}

function ReportDrawer({ campaign, onClose }: { campaign: Campaign; onClose: () => void }) {
  const { t } = useTranslation()
  const report = useQuery<Report>({ queryKey: ['wa-campaign-report', campaign.id], queryFn: () => apiGet(`/admin/whatsapp-campaigns/${campaign.id}/report`) })
  const log = useQuery<{ items: WhatsAppMessageRow[]; total: number }>({
    queryKey: ['wa-campaign-log', campaign.id],
    queryFn: () => apiGet(`/admin/config/whatsapp/messages?source=campaign&referenceId=${campaign.id}&limit=100`),
  })
  const r = report.data
  const money = (v: number) => `${v.toFixed(2)} ${t('wa_campaigns.sar')}`

  return (
    <Drawer
      title={`${t('wa_campaigns.report')} — ${campaign.code}`}
      open
      onClose={onClose}
      width={760}
      extra={<Button onClick={() => { report.refetch(); log.refetch() }}>{t('wa_campaigns.refresh')}</Button>}
    >
      {r && (
        <Row gutter={[12, 12]}>
          <Col span={8}><Card><Statistic title={t('wa_campaigns.targeted')} value={r.targeted} /></Card></Col>
          <Col span={8}><Card><Statistic title={t('wa_campaigns.sent')} value={r.sent} /></Card></Col>
          <Col span={8}><Card><Statistic title={t('wa_campaigns.failed')} value={r.failed} valueStyle={{ color: r.failed ? '#cf1322' : undefined }} /></Card></Col>
          <Col span={8}><Card><Statistic title={t('wa_campaigns.delivered_read')} value={`${r.messages.delivered + r.messages.read} / ${r.messages.read}`} /></Card></Col>
          <Col span={8}><Card><Statistic title={t('wa_campaigns.downloads')} value={r.downloads} /></Card></Col>
          <Col span={8}><Card><Statistic title={t('wa_campaigns.uses')} value={r.uses} suffix={<Typography.Text type="secondary" style={{ fontSize: 12 }}>{t('wa_campaigns.uses_split', { listed: r.listedUses, code: r.codeOnlyUses })}</Typography.Text>} /></Card></Col>
          <Col span={8}><Card><Statistic title={t('wa_campaigns.discount_total')} value={money(r.discount)} /></Card></Col>
          <Col span={8}><Card><Statistic title={t('wa_campaigns.sales')} value={money(r.sales)} /></Card></Col>
          <Col span={8}><Card><Statistic title={t('wa_campaigns.queued')} value={r.messages.queued} /></Card></Col>
        </Row>
      )}
      <Typography.Paragraph type="secondary" style={{ marginTop: 12 }}>{t('wa_campaigns.downloads_hint')}</Typography.Paragraph>
      <Table
        rowKey="id"
        size="small"
        loading={log.isLoading}
        dataSource={log.data?.items || []}
        pagination={{ pageSize: 20 }}
        columns={[
          { title: t('wa_campaigns.phone'), dataIndex: 'phoneMasked', render: (v?: string | null) => <span dir="ltr">{v || '—'}</span> },
          { title: t('wa_campaigns.status'), dataIndex: 'status', render: (v: string) => <Tag color={STATUS_COLOR[v]}>{t(`settings.wa_status_${v}`)}</Tag> },
          { title: t('wa_campaigns.attempts'), dataIndex: 'attempts' },
          { title: t('wa_campaigns.error'), dataIndex: 'error', render: (v?: string | null) => v || '—' },
          { title: t('wa_campaigns.time'), dataIndex: 'createdAt', render: (v: string) => dayjs(v).format('YYYY-MM-DD HH:mm') },
        ]}
      />
      {log.data && log.data.total > 100 && <Typography.Text type="secondary">{t('wa_campaigns.log_truncated', { total: log.data.total })}</Typography.Text>}
    </Drawer>
  )
}
