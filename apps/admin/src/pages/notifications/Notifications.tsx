import { useEffect, useState } from 'react'
import { Card, Form, Input, Button, Select, Row, Col, Alert, Space, Radio, Table, Tag } from 'antd'
import { SendOutlined, BellOutlined, ReloadOutlined } from '@ant-design/icons'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { apiGet, apiPost } from '../../api'
import '../../theme.css'

type Target = 'all' | 'users' | 'branch'
type SendLog = {
  id: string
  title: string
  body: string
  target: Target
  recipientCount: number
  deviceCount: number
  successCount: number
  failureCount: number
  status: 'queued' | 'retrying' | 'sent' | 'partial' | 'failed'
  lastError?: string | null
  createdAt: string
}

const STATUS_COLOR: Record<SendLog['status'], string> = {
  queued: 'default',
  retrying: 'processing',
  sent: 'success',
  partial: 'warning',
  failed: 'error',
}

export default function Notifications() {
  const { t } = useTranslation()
  const [form] = Form.useForm()
  const target: Target = Form.useWatch('target', form) || 'all'
  const userIds: string[] | undefined = Form.useWatch('userIds', form)
  const branchId: string | undefined = Form.useWatch('branchId', form)
  const [loading, setLoading] = useState(false)
  const [success, setSuccess] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [userSearch, setUserSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  // Keep labels of picked customers once they drop out of the search results.
  const [picked, setPicked] = useState<Record<string, string>>({})

  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedSearch(userSearch.trim()), 350)
    return () => window.clearTimeout(id)
  }, [userSearch])

  // Name or phone; the API matches phones against the decrypted number.
  const { data: users, isLoading: usersLoading } = useQuery<any[]>({
    queryKey: ['users', 'promo-clients', debouncedSearch],
    enabled: target === 'users',
    queryFn: async () => {
      const params = new URLSearchParams({ page: '1', limit: '50', role: 'user' })
      if (debouncedSearch) params.set('q', debouncedSearch)
      const res = await apiGet<{ users: any[] }>(`/users?${params.toString()}`)
      return Array.isArray(res) ? res : res.users || []
    },
  })

  const { data: branches } = useQuery<any[]>({
    queryKey: ['branches', 'for-select'],
    enabled: target === 'branch',
    queryFn: async () => {
      const res = await apiGet<any>('/content/branches?includeInactive=true')
      return Array.isArray(res) ? res : res.items || res.branches || []
    },
  })

  const audienceBody = { target, userIds: target === 'users' ? userIds : undefined, branchId: target === 'branch' ? branchId : undefined }
  const audienceReady = target === 'all' || (target === 'users' && !!userIds?.length) || (target === 'branch' && !!branchId)
  const { data: audience, isFetching: audienceLoading } = useQuery<{ users: number; devices: number }>({
    queryKey: ['promo-audience', audienceBody],
    enabled: audienceReady,
    queryFn: () => apiPost('/notifications/promo/audience', audienceBody),
  })

  const logs = useQuery<{ items: SendLog[] }>({
    queryKey: ['promo-logs'],
    queryFn: () => apiGet('/notifications/promo/logs?limit=50'),
    // Results arrive from the push queue after the send call returns.
    refetchInterval: (q) =>
      q.state.data?.items?.some((l) => l.status === 'queued' || l.status === 'retrying') ? 5000 : false,
  })

  const userOptions = (users || []).map((u: any) => ({
    label: `${u.name || u.email || '—'}${u.phone ? ` (${u.phone})` : ''}`,
    value: u.id,
  }))
  for (const id of userIds || []) {
    if (!userOptions.some((o) => o.value === id) && picked[id]) userOptions.push({ label: picked[id], value: id })
  }

  async function onFinish(values: any) {
    setLoading(true)
    setSuccess(null)
    setError(null)
    try {
      const res = await apiPost<{ users: number; devices: number }>('/notifications/promo', {
        ...audienceBody,
        title: values.title || undefined,
        message: values.message,
        lang: values.lang || 'ar',
        channels: ['push'],
      })
      setSuccess(t('promo.sent', { users: res.users, devices: res.devices }))
      logs.refetch()
    } catch (e: any) {
      setError(e?.message || t('promo.send_failed'))
    } finally {
      setLoading(false)
    }
  }

  const targetLabel = (v: Target) => t(`promo.target_${v}`)

  return (
    <div className="page-container">
      <div className="page-header">
        <div className="page-header-content">
          <div>
            <h1 className="page-title">
              <BellOutlined style={{ marginInlineEnd: 12 }} />
              {t('promo.title')}
            </h1>
            <p className="page-subtitle">{t('promo.subtitle')}</p>
          </div>
        </div>
      </div>

      <div className="page-content">
        <div className="page-content-inner">
          <Row gutter={[24, 24]}>
            <Col xs={24} lg={16}>
              <Card className="custom-card">
                <Form form={form} layout="vertical" onFinish={onFinish} initialValues={{ lang: 'ar', target: 'all' }}>
                  <Form.Item name="target" label={t('promo.audience')}>
                    <Radio.Group
                      optionType="button"
                      options={(['all', 'users', 'branch'] as Target[]).map((v) => ({ value: v, label: targetLabel(v) }))}
                    />
                  </Form.Item>

                  {target === 'users' && (
                    <Form.Item name="userIds" label={t('promo.customers')} rules={[{ required: true, message: t('promo.customers_required') }]}>
                      <Select
                        mode="multiple"
                        showSearch
                        filterOption={false}
                        onSearch={setUserSearch}
                        loading={usersLoading}
                        placeholder={t('promo.customers_placeholder')}
                        options={userOptions}
                        onChange={(_ids, opts) => {
                          const next = { ...picked }
                          for (const o of (opts as any[]) || []) if (o?.value) next[o.value] = o.label
                          setPicked(next)
                        }}
                      />
                    </Form.Item>
                  )}

                  {target === 'branch' && (
                    <Form.Item name="branchId" label={t('promo.branch')} rules={[{ required: true, message: t('promo.branch_required') }]}>
                      <Select
                        showSearch
                        optionFilterProp="label"
                        placeholder={t('promo.branch')}
                        options={(branches || []).map((b: any) => ({ value: b.id, label: b.name_ar || b.name_en || b.name }))}
                      />
                    </Form.Item>
                  )}

                  <Row gutter={16}>
                    <Col xs={24} md={16}>
                      <Form.Item name="title" label={t('promo.notif_title')}>
                        <Input maxLength={100} placeholder={t('promo.notif_title_placeholder')} />
                      </Form.Item>
                    </Col>
                    <Col xs={24} md={8}>
                      <Form.Item name="lang" label={t('promo.lang')}>
                        <Select options={[{ label: 'العربية', value: 'ar' }, { label: 'English', value: 'en' }]} />
                      </Form.Item>
                    </Col>
                  </Row>
                  <Form.Item name="message" label={t('promo.message')} rules={[{ required: true, message: t('promo.message_required') }]}>
                    <Input.TextArea rows={5} maxLength={1000} placeholder={t('promo.message_placeholder')} />
                  </Form.Item>

                  <Space direction="vertical" style={{ width: '100%' }}>
                    {audienceReady && audience && (
                      <Alert
                        type={audience.devices ? 'info' : 'warning'}
                        showIcon
                        message={audienceLoading ? t('promo.counting') : t('promo.audience_count', { users: audience.users, devices: audience.devices })}
                      />
                    )}
                    {success && <Alert type="success" message={success} showIcon />}
                    {error && <Alert type="error" message={error} showIcon />}
                    <Button type="primary" icon={<SendOutlined />} htmlType="submit" loading={loading} disabled={!audienceReady}>
                      {t('promo.send')}
                    </Button>
                  </Space>
                </Form>
              </Card>
            </Col>
            <Col xs={24} lg={8}>
              <Card className="custom-card">
                <h3 style={{ marginBottom: 8 }}>{t('promo.info_title')}</h3>
                <ul style={{ paddingInlineStart: 20, lineHeight: 1.8 }}>
                  <li>{t('promo.info_all')}</li>
                  <li>{t('promo.info_branch')}</li>
                  <li>{t('promo.info_inbox')}</li>
                </ul>
              </Card>
            </Col>
            <Col xs={24}>
              <Card
                className="custom-card"
                title={t('promo.log_title')}
                extra={<Button icon={<ReloadOutlined />} onClick={() => logs.refetch()} loading={logs.isFetching} />}
              >
                <Table<SendLog>
                  rowKey="id"
                  size="small"
                  loading={logs.isLoading}
                  dataSource={logs.data?.items || []}
                  pagination={{ pageSize: 10 }}
                  scroll={{ x: true }}
                  columns={[
                    { title: t('promo.col_date'), dataIndex: 'createdAt', render: (v: string) => new Date(v).toLocaleString() },
                    { title: t('promo.notif_title'), dataIndex: 'title', render: (v: string, r) => <span title={r.body}>{v}</span> },
                    { title: t('promo.audience'), dataIndex: 'target', render: (v: Target) => targetLabel(v) },
                    { title: t('promo.col_recipients'), dataIndex: 'recipientCount' },
                    { title: t('promo.col_devices'), dataIndex: 'deviceCount' },
                    { title: t('promo.col_success'), dataIndex: 'successCount' },
                    { title: t('promo.col_failed'), dataIndex: 'failureCount' },
                    {
                      title: t('promo.col_status'),
                      dataIndex: 'status',
                      render: (v: SendLog['status'], r) => (
                        <Tag color={STATUS_COLOR[v]} title={r.lastError || undefined}>
                          {t(`promo.status_${v}`)}
                        </Tag>
                      ),
                    },
                  ]}
                />
              </Card>
            </Col>
          </Row>
        </div>
      </div>
    </div>
  )
}
