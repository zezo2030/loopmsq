import { useEffect, useState } from 'react'
import { Button, Col, Form, InputNumber, Row, Switch, Typography, message } from 'antd'
import { useTranslation } from 'react-i18next'
import {
  getExpiryRemindersConfig,
  updateExpiryRemindersConfig,
  type ExpiryRemindersConfig,
} from '../shared/api'

export default function ExpiryRemindersTab() {
  const { t } = useTranslation()
  const [form] = Form.useForm<ExpiryRemindersConfig>()
  const [loading, setLoading] = useState(true)
  // Saving before the stored values arrive would overwrite them with blanks.
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    getExpiryRemindersConfig()
      .then((cfg) => {
        form.setFieldsValue(cfg)
        setLoaded(true)
      })
      .catch(() => message.error(t('reminders.load_failed')))
      .finally(() => setLoading(false))
  }, [form, t])

  const save = async (values: ExpiryRemindersConfig) => {
    setLoading(true)
    try {
      await updateExpiryRemindersConfig(values)
      message.success(t('reminders.saved'))
    } catch (e: any) {
      message.error(e?.message || t('reminders.save_failed'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div style={{ padding: '8px 4px 4px', maxWidth: 920 }}>
      <Form form={form} layout="vertical" onFinish={save}>
        <Typography.Paragraph type="secondary">{t('reminders.hint')}</Typography.Paragraph>
        <Form.Item name="enabled" label={t('reminders.enabled')} valuePropName="checked">
          <Switch />
        </Form.Item>
        <Row gutter={16}>
          <Col xs={24} sm={12}>
            <Form.Item name="subscriptionDays" label={t('reminders.subscription_days')} rules={[{ required: true }]}>
              <InputNumber min={1} max={60} precision={0} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
          <Col xs={24} sm={12}>
            <Form.Item name="ticketDays" label={t('reminders.ticket_days')} rules={[{ required: true }]}>
              <InputNumber min={1} max={60} precision={0} style={{ width: '100%' }} />
            </Form.Item>
          </Col>
        </Row>
        <Button type="primary" htmlType="submit" loading={loading} disabled={!loaded}>
          {t('reminders.save')}
        </Button>
      </Form>
    </div>
  )
}
