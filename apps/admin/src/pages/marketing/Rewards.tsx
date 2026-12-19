import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Button, DatePicker, Drawer, Form, Image, Input, InputNumber, Modal, Radio, Select, Space, Switch, Table, Tag, Typography, Upload, message,
} from 'antd'
import { UploadOutlined } from '@ant-design/icons'
import dayjs from 'dayjs'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { apiDelete, apiGet, apiPatch, apiPost } from '../../api'
import { resolveFileUrlWithBust } from '../../shared/url'

const PRODUCT_TYPES = ['ticket', 'offer', 'subscription', 'event', 'trip'] as const
type ProductType = (typeof PRODUCT_TYPES)[number]
const REWARD_TYPES = ['free', 'percentage', 'fixed', 'wallet_percentage', 'wallet_fixed'] as const
type RewardType = (typeof REWARD_TYPES)[number]
// Wallet credit and referral goals go to the customer only.
const isWallet = (v?: RewardType) => !!v?.startsWith('wallet_')

type Rule = {
  id: string
  name: string
  isActive: boolean
  branchIds: string[] | null
  conditionProductType: ProductType | 'referral'
  conditionProductId: string | null
  conditionQuantity: number
  minAmount: string | number | null
  rewardType: RewardType
  rewardValue: string | number | null
  rewardProductType: ProductType
  rewardProductId: string | null
  ticketHours: number | null
  beneficiary: 'self' | 'gift' | 'both'
  validityDays: number
  perCustomerLimit: number | null
  totalLimit: number | null
  giftNewUsersOnly: boolean
  startsAt: string | null
  endsAt: string | null
  imageUrl: string | null
  grantsCount?: number
}

type Grant = {
  id: string
  choice: 'keep' | 'gift'
  recipientName: string | null
  recipientPhoneMasked: string | null
  couponId: string | null
  walletAmount: string | null
  bookingId: string | null
  whatsappMessageId: string | null
  expiresAt: string
  createdAt: string
}

type NamedProduct = { id: string; title: string; offerCategory?: string }
type OfferLists = { offers?: NamedProduct[]; ticketOffers?: NamedProduct[]; hoursOffers?: NamedProduct[] }

type Branch = { id: string; name_ar: string }
type FormValues = Omit<Rule, 'id' | 'startsAt' | 'endsAt' | 'grantsCount'> & {
  window?: [dayjs.Dayjs | null, dayjs.Dayjs | null]
}

const selfOnly = (get: (name: string) => unknown) =>
  get('conditionProductType') === 'referral' || isWallet(get('rewardType') as RewardType)

const num = (v: unknown) => (v == null || v === '' ? null : Number(v))

export default function Rewards() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [editing, setEditing] = useState<Rule | null>(null)
  const [open, setOpen] = useState(false)
  const [grantsOf, setGrantsOf] = useState<Rule | null>(null)
  const [form] = Form.useForm()

  const { data: rules, isLoading } = useQuery<Rule[]>({ queryKey: ['rewards'], queryFn: () => apiGet('/admin/rewards') })
  const { data: branches } = useQuery<Branch[]>({ queryKey: ['branches:min'], queryFn: async () => {
    const res = await apiGet<Branch[] | { items?: Branch[]; branches?: Branch[] }>('/content/branches?includeInactive=true')
    return Array.isArray(res) ? res : (res.items || res.branches || [])
  }})
  const { data: products } = useQuery<{ value: string; label: string; type: ProductType }[]>({
    queryKey: ['rewards:products'],
    enabled: open,
    queryFn: async () => {
      const [offers, plans] = await Promise.all([
        apiGet<OfferLists>('/admin/offer-products?limit=500'),
        apiGet<{ plans?: NamedProduct[] }>('/admin/subscription-plans?limit=500'),
      ])
      const offerList = offers?.offers || [...(offers?.ticketOffers || []), ...(offers?.hoursOffers || [])]
      return [
        ...offerList.map((o) => ({ value: o.id, label: o.title, type: o.offerCategory === 'ticket_based' ? ('ticket' as const) : ('offer' as const) })),
        ...(plans?.plans || []).map((p) => ({ value: p.id, label: p.title, type: 'subscription' as const })),
      ]
    },
  })
  const { data: grants, isLoading: grantsLoading } = useQuery<Grant[]>({
    queryKey: ['rewards:grants', grantsOf?.id],
    enabled: !!grantsOf,
    queryFn: () => apiGet(`/admin/rewards/${grantsOf!.id}/grants`),
  })

  const done = (msg: string) => {
    message.success(msg)
    qc.invalidateQueries({ queryKey: ['rewards'] })
    setOpen(false)
    setEditing(null)
  }
  const save = useMutation({
    mutationFn: (body: Partial<Rule>) => (editing ? apiPatch(`/admin/rewards/${editing.id}`, body) : apiPost('/admin/rewards', body)),
    onSuccess: () => done(t('rewards.saved')),
    onError: (e: Error) => message.error(e?.message || t('rewards.save_failed')),
  })
  const toggle = useMutation({
    mutationFn: (r: Rule) => apiPatch(`/admin/rewards/${r.id}`, { isActive: !r.isActive }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rewards'] }),
  })
  const remove = useMutation({
    mutationFn: (id: string) => apiDelete(`/admin/rewards/${id}`),
    onSuccess: () => done(t('rewards.deleted')),
  })

  const branchName = (id: string) => branches?.find((b) => b.id === id)?.name_ar || id
  const productOptions = (type?: ProductType | 'referral') => (products || []).filter((p) => p.type === type)
  const ptLabel = (v: string) => t(`coupons.pt_${v}`)
  const rewardText = (r: Pick<Rule, 'rewardType' | 'rewardValue' | 'rewardProductType'>) =>
    isWallet(r.rewardType)
      ? t('rewards.wallet_of', { value: r.rewardType === 'wallet_percentage' ? `${Number(r.rewardValue)}%` : `${Number(r.rewardValue)} ${t('rewards.sar')}` })
      : r.rewardType === 'free'
      ? t('rewards.free_of', { product: ptLabel(r.rewardProductType) })
      : t('rewards.discount_of', {
          value: r.rewardType === 'percentage' ? `${Number(r.rewardValue)}%` : `${Number(r.rewardValue)} ${t('rewards.sar')}`,
          product: ptLabel(r.rewardProductType),
        })

  const openForm = (r: Rule | null) => {
    setEditing(r)
    form.resetFields()
    form.setFieldsValue(r
      ? {
          ...r,
          branchIds: r.branchIds || [],
          minAmount: num(r.minAmount),
          rewardValue: num(r.rewardValue),
          window: [r.startsAt ? dayjs(r.startsAt) : null, r.endsAt ? dayjs(r.endsAt) : null],
        }
      : { isActive: true, conditionProductType: 'ticket', conditionQuantity: 3, rewardType: 'free', rewardProductType: 'ticket', ticketHours: 2, beneficiary: 'both', validityDays: 30, branchIds: [] })
    setOpen(true)
  }

  const submit = (v: FormValues) => {
    const [startsAt, endsAt] = v.window || []
    const referral = v.conditionProductType === 'referral'
    const beneficiary = referral || isWallet(v.rewardType) ? 'self' : v.beneficiary
    save.mutate({
      name: v.name,
      isActive: v.isActive,
      branchIds: v.branchIds?.length ? v.branchIds : null,
      conditionProductType: v.conditionProductType,
      conditionProductId: referral ? null : v.conditionProductId || null,
      conditionQuantity: v.conditionQuantity,
      minAmount: num(v.minAmount),
      rewardType: v.rewardType,
      rewardValue: num(v.rewardValue),
      rewardProductType: v.rewardProductType || 'ticket',
      // A free ticket is plain hall entry, not a specific offer.
      rewardProductId: isWallet(v.rewardType) || (v.rewardType === 'free' && v.rewardProductType === 'ticket') ? null : v.rewardProductId || null,
      ticketHours: v.rewardType === 'free' && v.rewardProductType === 'ticket' ? v.ticketHours : null,
      beneficiary,
      validityDays: v.validityDays,
      perCustomerLimit: num(v.perCustomerLimit),
      totalLimit: num(v.totalLimit),
      giftNewUsersOnly: beneficiary !== 'self' && !!v.giftNewUsersOnly,
      startsAt: startsAt ? startsAt.startOf('day').toISOString() : null,
      endsAt: endsAt ? endsAt.endOf('day').toISOString() : null,
      imageUrl: v.imageUrl || null,
    })
  }

  return (
    <div>
      <Space style={{ marginBottom: 16, justifyContent: 'space-between', width: '100%' }}>
        <Typography.Title level={4} style={{ margin: 0 }}>{t('rewards.title')}</Typography.Title>
        <Button type="primary" onClick={() => openForm(null)}>{t('rewards.new')}</Button>
      </Space>
      <Alert type="info" showIcon style={{ marginBottom: 16 }} message={t('rewards.intro')} />
      <Table<Rule>
        rowKey="id"
        loading={isLoading}
        dataSource={rules || []}
        scroll={{ x: true }}
        columns={[
          { title: t('rewards.name'), dataIndex: 'name' },
          {
            title: t('rewards.condition'),
            render: (_, r) => r.conditionProductType === 'referral' ? t('rewards.refer_n', { n: r.conditionQuantity }) : t('rewards.buy_n', { n: r.conditionQuantity, product: ptLabel(r.conditionProductType) }),
          },
          { title: t('rewards.reward'), render: (_, r) => rewardText(r) },
          { title: t('rewards.beneficiary'), render: (_, r) => <><Tag>{t(`rewards.b_${r.beneficiary}`)}</Tag>{r.giftNewUsersOnly && <Tag color="gold">{t('rewards.new_users_only')}</Tag>}</> },
          {
            title: t('rewards.branches'),
            render: (_, r) => (r.branchIds?.length ? r.branchIds.map(branchName).join('، ') : t('rewards.all_branches')),
          },
          { title: t('rewards.validity_days'), dataIndex: 'validityDays' },
          { title: t('rewards.per_customer'), render: (_, r) => r.perCustomerLimit ?? '∞' },
          { title: t('rewards.total_limit'), render: (_, r) => r.totalLimit ?? '∞' },
          {
            title: t('rewards.grants'),
            render: (_, r) => <Button type="link" onClick={() => setGrantsOf(r)}>{r.grantsCount ?? 0}</Button>,
          },
          { title: t('rewards.active'), render: (_, r) => <Switch checked={r.isActive} onChange={() => toggle.mutate(r)} /> },
          {
            title: '',
            render: (_, r) => (
              <Space>
                <Button size="small" onClick={() => openForm(r)}>{t('rewards.edit')}</Button>
                <Button
                  size="small"
                  danger
                  onClick={() => Modal.confirm({ title: t('rewards.delete_confirm'), onOk: () => remove.mutateAsync(r.id) })}
                >
                  {t('rewards.delete')}
                </Button>
              </Space>
            ),
          },
        ]}
      />

      <Modal
        open={open}
        title={editing ? t('rewards.edit') : t('rewards.new')}
        onCancel={() => { setOpen(false); setEditing(null) }}
        onOk={() => form.submit()}
        confirmLoading={save.isPending}
        width={720}
        destroyOnClose
      >
        <Form form={form} layout="vertical" onFinish={submit}>
          <Form.Item name="name" label={t('rewards.name')} rules={[{ required: true, max: 150 }]}>
            <Input placeholder={t('rewards.name_ph')} />
          </Form.Item>
          <Form.Item name="isActive" label={t('rewards.active')} valuePropName="checked"><Switch /></Form.Item>
          <Form.Item name="branchIds" label={t('rewards.branches')} extra={t('rewards.branches_hint')}>
            <Select mode="multiple" allowClear options={(branches || []).map((b) => ({ value: b.id, label: b.name_ar }))} />
          </Form.Item>

          <Typography.Title level={5}>{t('rewards.condition')}</Typography.Title>
          <Space wrap align="start">
            <Form.Item name="conditionProductType" label={t('rewards.product_type')} rules={[{ required: true }]}>
              <Select style={{ width: 160 }} options={[...PRODUCT_TYPES.map((v) => ({ value: v as string, label: ptLabel(v) })), { value: 'referral', label: t('rewards.referral') }]} onChange={(v) => {
                form.setFieldValue('conditionProductId', null)
                if (v === 'referral' && form.getFieldValue('rewardType') === 'wallet_percentage') form.setFieldValue('rewardType', 'wallet_fixed')
              }} />
            </Form.Item>
            <Form.Item noStyle shouldUpdate={(a, b) => a.conditionProductType !== b.conditionProductType}>
              {({ getFieldValue }) => productOptions(getFieldValue('conditionProductType')).length > 0 && (
                <Form.Item name="conditionProductId" label={t('rewards.product_optional')}>
                  <Select allowClear style={{ width: 220 }} options={productOptions(getFieldValue('conditionProductType'))} />
                </Form.Item>
              )}
            </Form.Item>
            <Form.Item name="conditionQuantity" label={t('rewards.quantity')} rules={[{ required: true }]}>
              <InputNumber min={1} max={100} />
            </Form.Item>
            <Form.Item name="minAmount" label={t('rewards.min_amount')}>
              <InputNumber min={0} />
            </Form.Item>
          </Space>

          <Form.Item noStyle shouldUpdate={(a, b) => a.conditionProductType !== b.conditionProductType}>
            {({ getFieldValue }) => getFieldValue('conditionProductType') === 'referral' && (
              <Alert type="info" showIcon style={{ marginBottom: 16 }} message={t('rewards.referral_hint')} />
            )}
          </Form.Item>

          <Typography.Title level={5}>{t('rewards.reward')}</Typography.Title>
          <Form.Item noStyle shouldUpdate={(a, b) => a.conditionProductType !== b.conditionProductType}>
            {({ getFieldValue }) => (
              <Form.Item name="rewardType" label={t('rewards.reward_type')} rules={[{ required: true }]}>
                <Radio.Group options={REWARD_TYPES.map((v) => ({ value: v, label: t(`rewards.rt_${v}`), disabled: v === 'wallet_percentage' && getFieldValue('conditionProductType') === 'referral' }))} />
              </Form.Item>
            )}
          </Form.Item>
          <Space wrap align="start">
            <Form.Item noStyle shouldUpdate={(a, b) => a.rewardType !== b.rewardType}>
              {({ getFieldValue }) => !isWallet(getFieldValue('rewardType')) && (
                <Form.Item name="rewardProductType" label={t('rewards.product_type')} rules={[{ required: true }]}>
                  <Select style={{ width: 160 }} options={PRODUCT_TYPES.map((v) => ({ value: v, label: ptLabel(v) }))} onChange={() => form.setFieldValue('rewardProductId', null)} />
                </Form.Item>
              )}
            </Form.Item>
            <Form.Item noStyle shouldUpdate={(a, b) => a.rewardType !== b.rewardType || a.rewardProductType !== b.rewardProductType}>
              {({ getFieldValue }) => !isWallet(getFieldValue('rewardType')) && !(getFieldValue('rewardType') === 'free' && getFieldValue('rewardProductType') === 'ticket') && productOptions(getFieldValue('rewardProductType')).length > 0 && (
                <Form.Item name="rewardProductId" label={t('rewards.product_optional')}>
                  <Select allowClear style={{ width: 220 }} options={productOptions(getFieldValue('rewardProductType'))} />
                </Form.Item>
              )}
            </Form.Item>
            <Form.Item noStyle shouldUpdate={(a, b) => a.rewardType !== b.rewardType || a.rewardProductType !== b.rewardProductType}>
              {({ getFieldValue }) => {
                const free = getFieldValue('rewardType') === 'free'
                const percent = getFieldValue('rewardType')?.endsWith('percentage')
                return (
                  <>
                    <Form.Item
                      name="rewardValue"
                      label={free ? t('rewards.free_cap') : percent ? t('rewards.percent') : t('rewards.amount')}
                      extra={free ? t('rewards.free_cap_hint') : getFieldValue('rewardType') === 'wallet_percentage' ? t('rewards.wallet_percent_hint') : undefined}
                      rules={free ? [] : [{ required: true }]}
                    >
                      <InputNumber min={0.01} max={percent ? 100 : undefined} />
                    </Form.Item>
                    {free && getFieldValue('rewardProductType') === 'ticket' && (
                      <Form.Item name="ticketHours" label={t('rewards.ticket_hours')} extra={t('rewards.ticket_hours_hint')} rules={[{ required: true }]}>
                        <InputNumber min={1} max={12} />
                      </Form.Item>
                    )}
                  </>
                )
              }}
            </Form.Item>
          </Space>
          <Form.Item noStyle shouldUpdate>
            {({ getFieldValue }) => !selfOnly(getFieldValue) && (
              <>
                <Form.Item name="beneficiary" label={t('rewards.beneficiary')} rules={[{ required: true }]}>
                  <Radio.Group options={(['self', 'gift', 'both'] as const).map((v) => ({ value: v, label: t(`rewards.b_${v}`) }))} />
                </Form.Item>
                {getFieldValue('beneficiary') !== 'self' && (
                  <Form.Item name="giftNewUsersOnly" label={t('rewards.new_users_only')} extra={t('rewards.new_users_only_hint')} valuePropName="checked">
                    <Switch />
                  </Form.Item>
                )}
              </>
            )}
          </Form.Item>
          <Space wrap align="start">
            <Form.Item name="validityDays" label={t('rewards.validity_days')} rules={[{ required: true }]}>
              <InputNumber min={1} max={365} />
            </Form.Item>
            <Form.Item name="perCustomerLimit" label={t('rewards.per_customer')} extra={t('rewards.per_customer_hint')}>
              <InputNumber min={1} />
            </Form.Item>
            <Form.Item name="totalLimit" label={t('rewards.total_limit')} extra={t('rewards.total_limit_hint')}>
              <InputNumber min={1} />
            </Form.Item>
            <Form.Item name="window" label={t('rewards.window')}>
              <DatePicker.RangePicker allowEmpty={[true, true]} />
            </Form.Item>
          </Space>
          <Form.Item noStyle shouldUpdate>
            {({ getFieldValue }) => !selfOnly(getFieldValue) && getFieldValue('beneficiary') !== 'self' && (
              <Form.Item label={t('rewards.gift_image')} extra={t('rewards.gift_image_hint')} required>
                <Space direction="vertical">
                  {getFieldValue('imageUrl') && <Image src={resolveFileUrlWithBust(getFieldValue('imageUrl'))} width={200} style={{ borderRadius: 8 }} />}
                  <Upload
                    accept="image/png,image/jpeg"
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
            )}
          </Form.Item>
          <Form.Item noStyle shouldUpdate>
            {({ getFieldValue }) => (
              <Form.Item
                name="imageUrl"
                hidden
                rules={!selfOnly(getFieldValue) && getFieldValue('beneficiary') !== 'self' ? [{ required: true, message: t('rewards.gift_image_required') }] : []}
              >
                <Input />
              </Form.Item>
            )}
          </Form.Item>
        </Form>
      </Modal>

      <Drawer open={!!grantsOf} onClose={() => setGrantsOf(null)} width={760} title={`${t('rewards.grants')}: ${grantsOf?.name ?? ''}`}>
        <Table<Grant>
          rowKey="id"
          size="small"
          loading={grantsLoading}
          dataSource={grants || []}
          columns={[
            { title: t('rewards.granted_at'), render: (_, g) => dayjs(g.createdAt).format('YYYY-MM-DD HH:mm') },
            { title: t('rewards.choice'), render: (_, g) => <Tag color={g.choice === 'gift' ? 'magenta' : 'blue'}>{t(`rewards.c_${g.choice}`)}</Tag> },
            { title: t('rewards.recipient'), render: (_, g) => (g.choice === 'gift' ? `${g.recipientName ?? ''} ${g.recipientPhoneMasked ?? ''}` : '—') },
            { title: t('rewards.issued_as'), render: (_, g) => (g.walletAmount != null ? `${t('rewards.as_wallet')} ${Number(g.walletAmount)} ${t('rewards.sar')}` : g.bookingId ? t('rewards.as_ticket') : t('rewards.as_coupon')) },
            { title: t('rewards.whatsapp'), render: (_, g) => (g.whatsappMessageId ? t('rewards.yes') : '—') },
            { title: t('rewards.expires'), render: (_, g) => dayjs(g.expiresAt).format('YYYY-MM-DD') },
          ]}
        />
      </Drawer>
    </div>
  )
}
