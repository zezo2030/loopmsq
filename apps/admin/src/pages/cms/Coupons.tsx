import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Button, DatePicker, Form, Input, InputNumber, Modal, Select, Switch, Table, message } from 'antd'
import { useMemo, useState } from 'react'
import { apiDelete, apiGet, apiPatch, apiPost } from '../../api'
import dayjs from 'dayjs'
import { useLocation } from 'react-router-dom'
import { useAuth } from '../../shared/auth'
import { useTranslation } from 'react-i18next'

type Coupon = {
  id: string
  // null = the coupon works at every branch
  branchId: string | null
  code: string
  discountType: 'percentage' | 'fixed'
  discountValue: number
  startsAt?: string | null
  endsAt?: string | null
  isActive: boolean
  branchIds?: string[] | null
  productTypes?: string[] | null
  productIds?: string[] | null
  audience?: 'all' | 'new_customer' | 'phone_list' | 'user'
  targetUserId?: string | null
  autoApply?: boolean
  kind?: 'regular' | 'welcome' | 'campaign' | 'reward'
  minOrderAmount?: number | null
  usageLimit?: number | null
  perUserLimit?: number | null
}

const PRODUCT_TYPES = ['ticket', 'offer', 'subscription', 'event', 'trip']
const AUDIENCES = ['all', 'new_customer', 'phone_list', 'user']
const KINDS = ['regular', 'welcome', 'campaign', 'reward']
type NamedProduct = { id: string; title: string }
type OfferLists = { offers?: NamedProduct[]; ticketOffers?: NamedProduct[]; hoursOffers?: NamedProduct[] }

// welcome=true: the «Welcome offers» page, auto-applied coupons for new customers only.
export default function Coupons({ welcome = false }: { welcome?: boolean }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const location = useLocation()
  const { me } = useAuth()
  const isBranchMode = useMemo(() => location.pathname.startsWith('/branch'), [location.pathname])
  const enforcedBranchId = isBranchMode ? (me?.branchId || undefined) : undefined
  const [branchFilter, setBranchFilter] = useState<string | undefined>(enforcedBranchId)
  const { data, isLoading } = useQuery<Coupon[]>({ queryKey: ['coupons', branchFilter, isBranchMode], queryFn: () => apiGet(`/admin/coupons${(branchFilter || enforcedBranchId) ? `?branchId=${branchFilter || enforcedBranchId}` : ''}`) })
  const { data: branches } = useQuery<any[]>({ queryKey: ['branches:min'], queryFn: async () => {
    const res = await apiGet<any>('/content/branches?includeInactive=true')
    return Array.isArray(res) ? res : (res.items || res.branches || [])
  }})
  const [open, setOpen] = useState(false)
  // Offers and plans for the product picker, loaded only while the form is open.
  const { data: products } = useQuery<{ value: string; label: string }[]>({
    queryKey: ['coupons:products', enforcedBranchId],
    enabled: open,
    queryFn: async () => {
      // Branch managers cannot read the admin lists; use their branch's public lists.
      const [offers, plans] = await Promise.all(enforcedBranchId
        ? [apiGet<OfferLists>(`/branches/${enforcedBranchId}/offer-products`), apiGet<{ plans?: NamedProduct[] }>(`/branches/${enforcedBranchId}/subscription-plans`)] as const
        : [apiGet<OfferLists>('/admin/offer-products?limit=500'), apiGet<{ plans?: NamedProduct[] }>('/admin/subscription-plans?limit=500')] as const)
      const offerList = offers?.offers || [...(offers?.ticketOffers || []), ...(offers?.hoursOffers || [])]
      return [
        ...offerList.map((o) => ({ value: o.id, label: `${t('coupons.pt_offer')}: ${o.title}` })),
        ...(plans?.plans || []).map((p) => ({ value: p.id, label: `${t('coupons.pt_subscription')}: ${p.title}` })),
      ]
    },
  })
  const [previewOpen, setPreviewOpen] = useState(false)
  const [editing, setEditing] = useState<Coupon | null>(null)
  const [form] = Form.useForm()
  const [previewForm] = Form.useForm()

  const createMutation = useMutation({
    mutationFn: (body: Partial<Coupon>) => apiPost<Coupon>('/admin/coupons', body),
    onSuccess: () => { message.success(t('coupons.created')); qc.invalidateQueries({ queryKey: ['coupons'] }); setOpen(false) },
  })
  const updateMutation = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Partial<Coupon> }) => apiPatch(`/admin/coupons/${id}`, body),
    onSuccess: () => { message.success(t('coupons.updated')); qc.invalidateQueries({ queryKey: ['coupons'] }); setOpen(false); setEditing(null) },
  })
  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiDelete(`/admin/coupons/${id}`),
    onSuccess: () => { message.success(t('coupons.removed')); qc.invalidateQueries({ queryKey: ['coupons'] }) },
  })

  const previewMutation = useMutation({
    mutationFn: (body: { code: string; amount: number }) => apiPost('/coupons/preview', body),
    onSuccess: (res: any) => {
      if (res.valid) message.success(t('coupons.valid', { amount: res.finalAmount }))
      else message.error(t('coupons.invalid', { reason: res.reason }))
    }
  })

  const rows = welcome ? (data || []).filter((c) => c.kind === 'welcome') : (data || [])

  const columns = [
    { title: t('coupons.branch'), render: (_: any, r: Coupon) => {
      const ids = r.branchIds?.length ? r.branchIds : (r.branchId ? [r.branchId] : [])
      return ids.length ? ids.map(id => branches?.find(b => b.id === id)?.name_en || id).join('، ') : t('coupons.all_branches')
    } },
    { title: t('coupons.kind'), dataIndex: 'kind', render: (v?: string) => t(`coupons.kind_${v || 'regular'}`) },
    { title: t('coupons.audience'), dataIndex: 'audience', render: (v?: string) => t(`coupons.aud_${v || 'all'}`) },
    { title: t('coupons.code'), dataIndex: 'code' },
    { title: t('coupons.type'), dataIndex: 'discountType' },
    { title: t('coupons.value'), dataIndex: 'discountValue' },
    { title: t('coupons.active'), dataIndex: 'isActive', render: (v: boolean) => (v ? t('coupons.yes') : t('coupons.no')) },
    { title: t('coupons.schedule'), render: (_: any, r: Coupon) => `${r.startsAt ?? '-'} → ${r.endsAt ?? '-'}` },
    { title: t('coupons.actions'), render: (_: any, r: Coupon) => (
      <span style={{ display: 'flex', gap: 8 }}>
        <Button size="small" onClick={() => { setEditing(r); form.setFieldsValue({
          ...r,
          allBranches: !r.branchId && !r.branchIds?.length,
          branchIds: r.branchIds?.length ? r.branchIds : (r.branchId ? [r.branchId] : []),
          productTypes: r.productTypes || [],
          productIds: r.productIds || [],
          phonesText: '',
          range: [r.startsAt ? dayjs(r.startsAt) : null, r.endsAt ? dayjs(r.endsAt) : null]
        }); setOpen(true) }}>{t('coupons.edit')}</Button>
        <Button size="small" onClick={() => { setPreviewOpen(true); previewForm.setFieldsValue({ code: r.code }) }}>{t('coupons.preview')}</Button>
        <Button size="small" danger onClick={() => deleteMutation.mutate(r.id)}>{t('coupons.delete')}</Button>
      </span>
    )},
  ]

  return (
    <div>
      {welcome && <p style={{ marginBottom: 16 }}>{t('coupons.welcome_hint')}</p>}
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16 }}>
        {!isBranchMode && (
          <Select
            allowClear
            placeholder={t('coupons.filter_by_branch')}
            style={{ width: 240 }}
            value={branchFilter}
            onChange={(v) => setBranchFilter(v)}
            options={(branches || []).map(b => ({ value: b.id, label: b.name_en }))}
          />
        )}
        <Button onClick={() => { setPreviewOpen(true); previewForm.resetFields() }}>{t('coupons.preview_any_code')}</Button>
        <Button type="primary" onClick={() => { setEditing(null); form.resetFields(); setOpen(true) }}>{welcome ? t('coupons.new_welcome') : t('coupons.new_coupon')}</Button>
      </div>
      <Table rowKey="id" loading={isLoading} dataSource={rows} columns={columns as any} pagination={{ defaultPageSize: 10, showSizeChanger: true }} />

      <Modal
        title={editing ? t('coupons.edit_coupon') : t('coupons.create_coupon')}
        open={open}
        onCancel={() => { setOpen(false); setEditing(null) }}
        onOk={() => {
          form.validateFields().then(values => {
            const body: any = {
              // [] tells the API the coupon is valid at every branch.
              branchIds: enforcedBranchId ? [enforcedBranchId] : (values.allBranches ? [] : values.branchIds),
              code: values.code,
              discountType: values.discountType,
              discountValue: Number(values.discountValue),
              isActive: values.isActive ?? true,
              productTypes: values.productTypes || [],
              productIds: values.productIds || [],
              audience: welcome ? 'new_customer' : (values.audience || 'all'),
              targetUserId: !welcome && values.audience === 'user' ? values.targetUserId : null,
              autoApply: welcome || !!values.autoApply,
              kind: welcome ? 'welcome' : (values.kind || 'regular'),
              minOrderAmount: values.minOrderAmount ?? null,
              usageLimit: values.usageLimit ?? null,
              perUserLimit: values.perUserLimit ?? null,
            }
            const phones = String(values.phonesText || '').split(/[\n,،]+/).map((p: string) => p.trim()).filter(Boolean)
            if (values.audience === 'phone_list' && phones.length) body.phones = phones
            const [start, end] = values.range || []
            body.startsAt = start ? start.toISOString() : null
            body.endsAt = end ? end.toISOString() : null
            if (editing) updateMutation.mutate({ id: editing.id, body })
            else createMutation.mutate(body)
          })
        }}
      >
        <Form form={form} layout="vertical" initialValues={welcome
          ? { discountType: 'percentage', isActive: true, audience: 'new_customer', kind: 'welcome', autoApply: true, perUserLimit: 1 }
          : { discountType: 'percentage', isActive: true, audience: 'all', kind: 'regular', autoApply: false }}>
          {!isBranchMode && (
            <>
              <Form.Item name="allBranches" label={t('coupons.all_branches')} valuePropName="checked" extra={t('coupons.all_branches_hint')}>
                <Switch />
              </Form.Item>
              <Form.Item noStyle shouldUpdate={(prev, cur) => prev.allBranches !== cur.allBranches}>
                {({ getFieldValue }) => getFieldValue('allBranches') ? null : (
                  <Form.Item name="branchIds" label={t('coupons.branches')} rules={[{ required: true }]}>
                    <Select
                      mode="multiple"
                      placeholder={t('coupons.select_branch')}
                      options={(branches || []).map(b => ({ value: b.id, label: b.name_en }))}
                    />
                  </Form.Item>
                )}
              </Form.Item>
            </>
          )}
          <Form.Item name="code" label={t('coupons.code')} rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="discountType" label={t('coupons.discount_type')} rules={[{ required: true }]}>
            <Select options={[{ value: 'percentage', label: t('coupons.percentage') }, { value: 'fixed', label: t('coupons.fixed') }]} />
          </Form.Item>
          <Form.Item name="discountValue" label={t('coupons.discount_value')} rules={[{ required: true }]}>
            <InputNumber style={{ width: '100%' }} min={0} />
          </Form.Item>
          <Form.Item name="minOrderAmount" label={t('coupons.min_order_amount')}>
            <InputNumber style={{ width: '100%' }} min={0} />
          </Form.Item>
          <Form.Item name="productTypes" label={t('coupons.product_types')} extra={t('coupons.product_types_hint')}>
            <Select mode="multiple" allowClear options={PRODUCT_TYPES.map(v => ({ value: v, label: t(`coupons.pt_${v}`) }))} />
          </Form.Item>
          <Form.Item name="productIds" label={t('coupons.products')} extra={t('coupons.products_hint')}>
            <Select mode="multiple" allowClear optionFilterProp="label" options={products || []} />
          </Form.Item>
          <Form.Item name="perUserLimit" label={t('coupons.per_user_limit')} extra={t('coupons.limit_hint')}>
            <InputNumber min={1} precision={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="usageLimit" label={t('coupons.usage_limit')} extra={t('coupons.limit_hint')}>
            <InputNumber min={1} precision={0} style={{ width: '100%' }} />
          </Form.Item>
          {!welcome && (
            <>
          <Form.Item name="kind" label={t('coupons.kind')}>
            <Select options={KINDS.map(v => ({ value: v, label: t(`coupons.kind_${v}`) }))} />
          </Form.Item>
          <Form.Item name="audience" label={t('coupons.audience')}>
            <Select options={AUDIENCES.map(v => ({ value: v, label: t(`coupons.aud_${v}`) }))} />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(prev, cur) => prev.audience !== cur.audience}>
            {({ getFieldValue }) => getFieldValue('audience') === 'phone_list' ? (
              <Form.Item
                name="phonesText"
                label={t('coupons.phones')}
                extra={editing ? t('coupons.phones_keep_hint') : t('coupons.phones_hint')}
                rules={editing ? [] : [{ required: true }]}
              >
                <Input.TextArea rows={4} />
              </Form.Item>
            ) : getFieldValue('audience') === 'user' ? (
              <Form.Item name="targetUserId" label={t('coupons.target_user')} rules={[{ required: true }]}>
                <Input />
              </Form.Item>
            ) : null}
          </Form.Item>
          <Form.Item name="autoApply" label={t('coupons.auto_apply')} valuePropName="checked" extra={t('coupons.auto_apply_hint')}>
            <Switch />
          </Form.Item>
            </>
          )}
          <Form.Item name="range" label={t('coupons.schedule')}>
            <DatePicker.RangePicker showTime />
          </Form.Item>
          <Form.Item name="isActive" label={t('coupons.active')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={t('coupons.preview_discount')}
        open={previewOpen}
        onCancel={() => setPreviewOpen(false)}
        onOk={() => {
          previewForm.validateFields().then(values => {
            previewMutation.mutate({ code: values.code, amount: Number(values.amount) })
          })
        }}
      >
        <Form form={previewForm} layout="vertical">
          <Form.Item name="code" label={t('coupons.code')} rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="amount" label={t('coupons.amount')} rules={[{ required: true }]}>
            <InputNumber style={{ width: '100%' }} min={0} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}


