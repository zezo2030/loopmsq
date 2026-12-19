import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Alert, Button, DatePicker, Form, Input, InputNumber, Modal, Popconfirm, Select, Switch, Table, message } from 'antd'
import { useState } from 'react'
import { apiDelete, apiGet, apiPatch, apiPost } from '../../api'
import dayjs from 'dayjs'
import { useTranslation } from 'react-i18next'

type EventPackage = {
  id: string
  branchId: string | null
  eventType: string
  name: string
  description?: string | null
  basePrice: number
  includedPersons: number
  pricePerPerson: number
  maxPersons?: number | null
  startsAt?: string | null
  endsAt?: string | null
  isActive: boolean
  items?: string[] | null
}

// Same types the customer app offers.
const EVENT_TYPES = ['all', 'birthday', 'graduation', 'family', 'other']
const ALL_BRANCHES = 'all'

export default function Packages() {
  const { t, i18n } = useTranslation()
  const qc = useQueryClient()
  const { data, isLoading } = useQuery<EventPackage[]>({ queryKey: ['packages'], queryFn: () => apiGet('/admin/packages') })
  const { data: branches } = useQuery<any[]>({
    queryKey: ['branches:min'],
    queryFn: async () => {
      const res = await apiGet<any>('/content/branches?includeInactive=true')
      return Array.isArray(res) ? res : (res.items || res.branches || [])
    },
  })
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<EventPackage | null>(null)
  const [form] = Form.useForm()

  const branchName = (b: any) => (i18n.language.startsWith('ar') ? b.name_ar : b.name_en) || b.name_en
  const onError = (e: any) => message.error(e?.message || t('packages.failed'))
  const refresh = () => qc.invalidateQueries({ queryKey: ['packages'] })

  const saveMutation = useMutation({
    mutationFn: (body: any) => (editing ? apiPatch(`/admin/packages/${editing.id}`, body) : apiPost('/admin/packages', body)),
    onSuccess: () => { message.success(t(editing ? 'packages.updated' : 'packages.created')); refresh(); setOpen(false) },
    onError,
  })
  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiDelete(`/admin/packages/${id}`),
    onSuccess: () => { message.success(t('packages.removed')); refresh() },
    onError,
  })

  const openForm = (r: EventPackage | null) => {
    setEditing(r)
    form.resetFields()
    if (r) {
      form.setFieldsValue({
        ...r,
        branchId: r.branchId || ALL_BRANCHES,
        items: r.items || [],
        range: [r.startsAt ? dayjs(r.startsAt) : null, r.endsAt ? dayjs(r.endsAt) : null],
      })
    }
    setOpen(true)
  }

  const submit = (v: any) =>
    saveMutation.mutate({
      branchId: v.branchId === ALL_BRANCHES ? null : v.branchId,
      eventType: v.eventType,
      name: v.name,
      description: v.description || null,
      basePrice: Number(v.basePrice),
      includedPersons: v.includedPersons,
      pricePerPerson: Number(v.pricePerPerson),
      maxPersons: v.maxPersons ?? null,
      items: v.items || [],
      isActive: v.isActive,
      startsAt: v.range?.[0]?.toISOString() ?? null,
      endsAt: v.range?.[1]?.toISOString() ?? null,
    })

  const columns = [
    { title: t('packages.name'), dataIndex: 'name' },
    { title: t('packages.branch'), dataIndex: 'branchId', render: (id: string | null) => {
      const b = branches?.find((x: any) => x.id === id)
      return id ? (b ? branchName(b) : id) : t('packages.all_branches')
    } },
    { title: t('packages.event_type'), dataIndex: 'eventType', render: (v: string) => t(`packages.type_${v}`, v) },
    { title: t('packages.base_price'), dataIndex: 'basePrice' },
    { title: t('packages.included_persons'), dataIndex: 'includedPersons' },
    { title: t('packages.price_per_person'), dataIndex: 'pricePerPerson' },
    { title: t('packages.items'), dataIndex: 'items', render: (v?: string[] | null) => (v || []).join('، ') },
    { title: t('packages.active'), dataIndex: 'isActive', render: (v: boolean) => (v ? t('packages.yes') : t('packages.no')) },
    { title: t('packages.actions'), render: (_: any, r: EventPackage) => (
      <span style={{ display: 'flex', gap: 8 }}>
        <Button size="small" onClick={() => openForm(r)}>{t('packages.edit')}</Button>
        <Popconfirm title={t('packages.delete_confirm')} onConfirm={() => deleteMutation.mutate(r.id)}>
          <Button size="small" danger>{t('packages.delete')}</Button>
        </Popconfirm>
      </span>
    )},
  ]

  return (
    <div>
      <Alert type="info" showIcon style={{ marginBottom: 16 }} message={t('packages.hint')} />
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 16 }}>
        <Button type="primary" onClick={() => openForm(null)}>{t('packages.new_package')}</Button>
      </div>
      <Table rowKey="id" loading={isLoading} dataSource={data || []} columns={columns as any} scroll={{ x: true }} pagination={{ defaultPageSize: 10, showSizeChanger: true }} />

      <Modal
        title={editing ? t('packages.edit_package') : t('packages.create_package')}
        open={open}
        onCancel={() => setOpen(false)}
        confirmLoading={saveMutation.isPending}
        onOk={() => form.submit()}
      >
        <Form form={form} layout="vertical" onFinish={submit} initialValues={{ isActive: true, branchId: ALL_BRANCHES, eventType: 'all', pricePerPerson: 0 }}>
          <Form.Item name="name" label={t('packages.name')} rules={[{ required: true, whitespace: true, max: 120 }]}>
            <Input />
          </Form.Item>
          <Form.Item name="branchId" label={t('packages.branch')} rules={[{ required: true }]}>
            <Select
              options={[
                { value: ALL_BRANCHES, label: t('packages.all_branches') },
                ...(branches || []).map((b: any) => ({ value: b.id, label: branchName(b) })),
              ]}
            />
          </Form.Item>
          <Form.Item name="eventType" label={t('packages.event_type')} rules={[{ required: true }]}>
            <Select options={EVENT_TYPES.map((v) => ({ value: v, label: t(`packages.type_${v}`) }))} />
          </Form.Item>
          <Form.Item name="basePrice" label={t('packages.base_price')} rules={[{ required: true }]}>
            <InputNumber min={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="includedPersons" label={t('packages.included_persons')} rules={[{ required: true }]}>
            <InputNumber min={1} precision={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="pricePerPerson" label={t('packages.price_per_person')} rules={[{ required: true }]}>
            <InputNumber min={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item
            name="maxPersons"
            label={t('packages.max_persons')}
            extra={t('packages.max_persons_hint')}
            dependencies={['includedPersons']}
            rules={[({ getFieldValue }) => ({
              validator: (_, v) => (v && v < (getFieldValue('includedPersons') || 0) ? Promise.reject(new Error(t('packages.max_persons_error'))) : Promise.resolve()),
            })]}
          >
            <InputNumber min={1} precision={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="items" label={t('packages.items')} extra={t('packages.items_hint')}>
            <Select mode="tags" open={false} suffixIcon={null} />
          </Form.Item>
          <Form.Item name="description" label={t('packages.description')}>
            <Input.TextArea rows={3} />
          </Form.Item>
          <Form.Item name="range" label={t('packages.schedule')}>
            <DatePicker.RangePicker showTime allowEmpty={[true, true]} />
          </Form.Item>
          <Form.Item name="isActive" label={t('packages.active')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}
