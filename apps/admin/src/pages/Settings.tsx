import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import {
  DeleteOutlined,
  PlusOutlined,
  SettingOutlined,
  BarChartOutlined,
  MessageOutlined,
  FileTextOutlined,
  MobileOutlined,
  BellOutlined,
} from '@ant-design/icons'
import { Card, Form, Switch, Input, InputNumber, Button, message, Tabs, Space, Row, Col, Typography, Table, Tag, Tooltip } from 'antd'
import { useTranslation } from 'react-i18next'
import {
  getWhatsAppConfig,
  getOtpConfig,
  updateWhatsAppConfig,
  updateOtpConfig,
  testWhatsApp,
  testGiftTemplate,
  testWhatsAppTemplate,
  getWhatsAppMessages,
  getPrivateEventTermsConfig,
  updatePrivateEventTermsConfig,
  getAppVersionConfig,
  updateAppVersionConfig,
  type OtpConfig,
  type PrivateEventTermsConfig,
  type WhatsAppMessageRow,
  type WhatsAppTemplateKey,
} from '../shared/api'

import ExpiryRemindersTab from './ExpiryRemindersTab'

const { Title, Text } = Typography

// Mirrors DEFAULT_WHATSAPP_TEMPLATES in the API (used when a field is left empty).
const DEFAULT_WA_TEMPLATES: Record<WhatsAppTemplateKey, { name: string; lang: string }> = {
  campaign: { name: 'kinetic_app_campaign', lang: 'ar' },
  ticket: { name: 'kinetic_free_ticket', lang: 'ar' },
  reward: { name: 'kinetic_reward_gift', lang: 'ar' },
}

const WA_STATUS_COLOR: Record<WhatsAppMessageRow['status'], string> = {
  queued: 'default',
  sent: 'blue',
  delivered: 'cyan',
  read: 'green',
  failed: 'red',
}

const sectionBox: CSSProperties = {
  border: '1px solid var(--border-color)',
  borderRadius: 'var(--radius-md)',
  background: 'var(--background-main)',
  padding: 20,
  marginBottom: 20,
}

const tabPaneWrap: CSSProperties = {
  padding: '8px 4px 4px',
  maxWidth: 920,
}

function FormActions({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: 12,
        justifyContent: 'flex-end',
        marginTop: 24,
        paddingTop: 20,
        borderTop: '1px solid var(--border-color)',
      }}
    >
      {children}
    </div>
  )
}

export default function Settings() {
  const { t } = useTranslation()
  const [form] = Form.useForm()
  const [privateEventTermsForm] = Form.useForm()
  const [appVersionForm] = Form.useForm()
  const [loading, setLoading] = useState(false)
  const [privateEventTermsLoading, setPrivateEventTermsLoading] = useState(false)
  const [appVersionLoading, setAppVersionLoading] = useState(false)
  const [waMessages, setWaMessages] = useState<WhatsAppMessageRow[]>([])
  const [waMessagesLoading, setWaMessagesLoading] = useState(false)

  const loadWaMessages = async () => {
    setWaMessagesLoading(true)
    try {
      setWaMessages((await getWhatsAppMessages(20)).items)
    } catch {
      /* table stays as it was */
    } finally {
      setWaMessagesLoading(false)
    }
  }

  useEffect(() => {
    try {
      const analyticsEnabled = localStorage.getItem('settings.analyticsEnabled') === 'true'
      const gtmId = localStorage.getItem('settings.gtmId') || ''
      const pixelEnabled = localStorage.getItem('settings.pixelEnabled') === 'true'
      const pixelId = localStorage.getItem('settings.pixelId') || ''
      form.setFieldsValue({ analyticsEnabled, gtmId, pixelEnabled, pixelId })
    } catch {}

    ;(async () => {
      try {
        const [whatsapp, otp] = await Promise.all([
          getWhatsAppConfig().catch(() => null),
          getOtpConfig().catch(() => null),
        ])
        const values: any = {}
        if (whatsapp) {
          values.smsEnabled = whatsapp.enabled
          values.whatsappAccessToken = (whatsapp as any).whatsappAccessToken || ''
          values.whatsappPhoneNumberId = (whatsapp as any).whatsappPhoneNumberId || ''
          values.templates = whatsapp.templates || {}
        }
        if (otp) {
          values.otpEnabled = otp.enabled
          values.otpLength = otp.length
          values.otpExpiry = otp.expirySeconds
          values.otpRateTtl = otp.rateTtlSeconds
          values.otpRateMax = otp.rateMaxAttempts
        }
        form.setFieldsValue(values)
      } catch {}
    })()

    void loadWaMessages()

    ;(async () => {
      setPrivateEventTermsLoading(true)
      try {
        const privateEventTerms = await getPrivateEventTermsConfig().catch(() => null)
        const terms = privateEventTerms?.terms?.length
          ? privateEventTerms.terms
          : ['']
        privateEventTermsForm.setFieldsValue({
          ...privateEventTerms,
          terms: terms.map((term) => ({ value: term })),
        })
      } catch {
        privateEventTermsForm.setFieldsValue({ terms: [{ value: '' }] })
      } finally {
        setPrivateEventTermsLoading(false)
      }
    })()

    ;(async () => {
      setAppVersionLoading(true)
      try {
        const appVersion = await getAppVersionConfig().catch(() => null)
        if (appVersion) {
          appVersionForm.setFieldsValue({
            enabled: appVersion.enabled,
            serverEnforced: appVersion.serverEnforced,
            blockLegacy: appVersion.blockLegacy,
            minRequiredVersionAndroid: appVersion.minRequiredVersionAndroid,
            minRequiredVersionIos: appVersion.minRequiredVersionIos,
            androidStoreUrl: appVersion.androidStoreUrl,
            iosStoreUrl: appVersion.iosStoreUrl,
            message: appVersion.message,
          })
        }
      } catch {
        /* keep defaults */
      } finally {
        setAppVersionLoading(false)
      }
    })()
  }, [form, privateEventTermsForm, appVersionForm])

  const onSave = async (values: any) => {
    setLoading(true)
    try {
      localStorage.setItem('settings.analyticsEnabled', values.analyticsEnabled ? 'true' : 'false')
      if (values.gtmId !== undefined) localStorage.setItem('settings.gtmId', values.gtmId)
      localStorage.setItem('settings.pixelEnabled', values.pixelEnabled ? 'true' : 'false')
      if (values.pixelId !== undefined) localStorage.setItem('settings.pixelId', values.pixelId)

      try {
        if (
          values.smsEnabled !== undefined ||
          values.whatsappAccessToken ||
          values.whatsappPhoneNumberId
        ) {
          const whatsappPayload: any = { provider: 'whatsapp' }

          if (values.smsEnabled !== undefined) {
            whatsappPayload.enabled = values.smsEnabled
          }

          if (values.whatsappPhoneNumberId) {
            whatsappPayload.whatsappPhoneNumberId = values.whatsappPhoneNumberId
          }

          if (values.templates) {
            whatsappPayload.templates = values.templates
          }

          if (
            values.whatsappAccessToken &&
            values.whatsappAccessToken !== '****' &&
            String(values.whatsappAccessToken).length >= 10
          ) {
            whatsappPayload.whatsappAccessToken = values.whatsappAccessToken
          }

          if (Object.keys(whatsappPayload).length > 1) {
            await updateWhatsAppConfig(whatsappPayload)
          }
        }

        const otpPayload: Partial<OtpConfig> = {
          enabled: values.otpEnabled,
          length: Number(values.otpLength || 6),
          expirySeconds: Number(values.otpExpiry || 300),
          rateTtlSeconds: Number(values.otpRateTtl || 300),
          rateMaxAttempts: Number(values.otpRateMax || 3),
        }
        await updateOtpConfig(otpPayload)

        message.success(t('settings.saved') || 'Saved')
      } catch (e: any) {
        console.error('Settings save error:', e)
        message.error(e?.message || (t('settings.save_failed') || 'Failed to save'))
      }
    } catch (e: any) {
      message.error(e?.message || (t('settings.save_failed') || 'Failed to save'))
    } finally {
      setLoading(false)
    }
  }

  const smsOtpTab = (
    <div style={tabPaneWrap}>
      <Form form={form} layout="vertical" onFinish={onSave} requiredMark="optional">
        <div style={sectionBox}>
          <Title level={5} style={{ marginTop: 0, marginBottom: 4 }}>
            {t('settings.whatsapp_section') || 'WhatsApp Cloud API'}
          </Title>
          <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
            {t('settings.whatsapp_section_hint') || 'Credentials for sending OTP and notifications via WhatsApp.'}
          </Text>
          <Form.Item name="smsEnabled" label={t('settings.enable_sms') || 'Enable SMS Service'} valuePropName="checked">
            <Switch />
          </Form.Item>
          <Row gutter={[16, 0]}>
            <Col xs={24} lg={12}>
              <Form.Item name="whatsappAccessToken" label={t('settings.whatsapp_access_token') || 'WhatsApp Access Token'}>
                <Input.Password placeholder={t('settings.whatsapp_access_token_ph') || 'EAAB...'} />
              </Form.Item>
            </Col>
            <Col xs={24} lg={12}>
              <Form.Item name="whatsappPhoneNumberId" label={t('settings.whatsapp_phone_number_id') || 'WhatsApp Phone Number ID'}>
                <Input placeholder={t('settings.whatsapp_phone_number_id_ph') || '123456789012345'} />
              </Form.Item>
            </Col>
          </Row>
        </div>

        <div style={sectionBox}>
          <Title level={5} style={{ marginTop: 0, marginBottom: 4 }}>
            {t('settings.wa_templates_section')}
          </Title>
          <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
            {t('settings.wa_templates_hint')}
          </Text>
          {(Object.keys(DEFAULT_WA_TEMPLATES) as WhatsAppTemplateKey[]).map((key) => (
            <Row gutter={[16, 0]} key={key}>
              <Col xs={24} md={16}>
                <Form.Item
                  name={['templates', key, 'name']}
                  label={`${t(`settings.wa_tpl_${key}`)} — ${t('settings.wa_tpl_name')}`}
                  rules={[{ pattern: /^[a-z0-9_]*$/, message: 'a-z 0-9 _' }]}
                >
                  <Input placeholder={DEFAULT_WA_TEMPLATES[key].name} dir="ltr" />
                </Form.Item>
              </Col>
              <Col xs={24} md={8}>
                <Form.Item
                  name={['templates', key, 'lang']}
                  label={t('settings.wa_tpl_lang')}
                  rules={[{ pattern: /^([a-z]{2,3}(_[A-Z]{2})?)?$/, message: 'ar, en_US' }]}
                >
                  <Input placeholder={DEFAULT_WA_TEMPLATES[key].lang} dir="ltr" />
                </Form.Item>
              </Col>
            </Row>
          ))}
        </div>

        <div style={sectionBox}>
          <Title level={5} style={{ marginTop: 0, marginBottom: 4 }}>
            {t('settings.otp_section') || 'OTP verification'}
          </Title>
          <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
            {t('settings.otp_section_hint') || 'Control code length, expiry, and rate limiting for sign-in OTPs.'}
          </Text>
          <Form.Item name="otpEnabled" label={t('settings.enable_otp') || 'Enable OTP Verification'} valuePropName="checked">
            <Switch />
          </Form.Item>
          <Row gutter={[16, 0]}>
            <Col xs={24} sm={12}>
              <Form.Item name="otpLength" label={t('settings.otp_length') || 'OTP Length'}>
                <Input type="number" min={4} max={8} placeholder="6" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="otpExpiry" label={t('settings.otp_expiry') || 'OTP Expiry (seconds)'}>
                <Input type="number" min={60} max={600} placeholder="300" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="otpRateTtl" label={t('settings.otp_rate_ttl') || 'Rate Limit TTL (seconds)'}>
                <Input type="number" min={60} max={3600} placeholder="300" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item name="otpRateMax" label={t('settings.otp_rate_max') || 'Rate Limit Max Attempts'}>
                <Input type="number" min={1} max={10} placeholder="3" />
              </Form.Item>
            </Col>
          </Row>
        </div>

        <div style={{ ...sectionBox, marginBottom: 0 }}>
          <Title level={5} style={{ marginTop: 0, marginBottom: 4 }}>
            {t('settings.test_section') || 'Test send'}
          </Title>
          <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
            {t('settings.test_section_hint') || 'Send a test message to verify WhatsApp configuration (save credentials first).'}
          </Text>
          <Row gutter={[16, 16]} align="bottom">
            <Col xs={24} md={14}>
              <Form.Item name="testPhone" label={t('settings.test_phone') || 'Test Phone Number'} style={{ marginBottom: 0 }}>
                <Input placeholder={t('settings.test_phone_ph') || '+966500000000'} />
              </Form.Item>
              <Form.Item name="testImageUrl" label={t('settings.test_image_url')} style={{ marginTop: 16, marginBottom: 0 }}>
                <Input placeholder="https://..." dir="ltr" />
              </Form.Item>
            </Col>
            <Col xs={24} md={10}>
              <Space wrap>
                <Button
                  onClick={async () => {
                    const v = form.getFieldsValue()
                    try {
                      await testWhatsApp(v.testPhone, '123456')
                      message.success(t('settings.whatsapp_test_success') || 'Test WhatsApp message sent')
                    } catch (e: any) {
                      message.error(e?.message || (t('settings.whatsapp_test_failed') || 'WhatsApp test failed'))
                    }
                  }}
                >
                  {t('settings.test_whatsapp') || 'Test WhatsApp'}
                </Button>
                <Button
                  onClick={async () => {
                    const v = form.getFieldsValue()
                    try {
                      await testGiftTemplate({
                        to: v.testPhone,
                        senderName: 'أحد أحبّائك',
                        productTitle: 'اشتراك تجريبي',
                        branchName: 'فرع تجريبي',
                        claimUrl: 'https://kinetic-app-sa.org/gift/claim?token=test-token',
                      })
                      message.success('Gift template test sent')
                    } catch (e: any) {
                      message.error(e?.message || 'Gift template test failed')
                    }
                  }}
                >
                  Test Gift Template
                </Button>
                <Button
                  onClick={async () => {
                    const v = form.getFieldsValue()
                    const tpl = v.templates?.campaign || {}
                    try {
                      // Sample values for kinetic_app_campaign: 3 body params, copy-code button 0, url button 1.
                      await testWhatsAppTemplate({
                        to: v.testPhone,
                        name: tpl.name || DEFAULT_WA_TEMPLATES.campaign.name,
                        lang: tpl.lang || DEFAULT_WA_TEMPLATES.campaign.lang,
                        bodyParams: ['20%', 'الاشتراكات', '31 يناير 2027'],
                        headerImageUrl: v.testImageUrl || undefined,
                        buttons: [
                          { type: 'copy_code', index: 0, value: 'KANTIK20' },
                          { type: 'url', index: 1, value: 'KANTIK20' },
                        ],
                      })
                      message.success(t('settings.test_template_queued'))
                      setTimeout(() => void loadWaMessages(), 3000)
                    } catch (e: any) {
                      message.error(e?.message || t('settings.test_template_failed'))
                    }
                  }}
                >
                  {t('settings.test_campaign_template')}
                </Button>
              </Space>
            </Col>
          </Row>
        </div>

        <div style={{ ...sectionBox, marginTop: 20, marginBottom: 0 }}>
          <Space style={{ width: '100%', justifyContent: 'space-between', marginBottom: 12 }} wrap>
            <div>
              <Title level={5} style={{ marginTop: 0, marginBottom: 4 }}>
                {t('settings.wa_messages_section')}
              </Title>
              <Text type="secondary">{t('settings.wa_messages_hint')}</Text>
            </div>
            <Button onClick={() => void loadWaMessages()} loading={waMessagesLoading}>
              {t('settings.wa_refresh')}
            </Button>
          </Space>
          <Table<WhatsAppMessageRow>
            rowKey="id"
            size="small"
            loading={waMessagesLoading}
            dataSource={waMessages}
            pagination={false}
            scroll={{ x: true }}
            columns={[
              {
                title: t('settings.wa_msg_time'),
                dataIndex: 'createdAt',
                render: (v: string) => new Date(v).toLocaleString(),
              },
              {
                title: t('settings.wa_msg_source'),
                dataIndex: 'source',
                render: (v: WhatsAppMessageRow['source']) => t(`settings.wa_source_${v}`),
              },
              { title: t('settings.wa_msg_template'), dataIndex: 'templateName' },
              {
                title: t('settings.wa_msg_status'),
                dataIndex: 'status',
                render: (v: WhatsAppMessageRow['status']) => (
                  <Tag color={WA_STATUS_COLOR[v]}>{t(`settings.wa_status_${v}`)}</Tag>
                ),
              },
              {
                title: t('settings.wa_msg_error'),
                dataIndex: 'error',
                ellipsis: true,
                render: (v?: string | null) =>
                  v ? (
                    <Tooltip title={v}>
                      <span>{v}</span>
                    </Tooltip>
                  ) : (
                    '—'
                  ),
              },
            ]}
          />
        </div>

        <FormActions>
          <Button type="primary" htmlType="submit" loading={loading} size="large">
            {t('common.save') || 'Save'}
          </Button>
        </FormActions>
      </Form>
    </div>
  )

  const analyticsTab = (
    <div style={tabPaneWrap}>
      <Form form={form} layout="vertical" onFinish={onSave} requiredMark="optional">
        <div style={sectionBox}>
          <Title level={5} style={{ marginTop: 0, marginBottom: 4 }}>
            {t('settings.gtm_section') || 'Google Tag Manager'}
          </Title>
          <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
            {t('settings.gtm_section_hint') || 'Loads in the admin app when enabled. Stored in this browser only.'}
          </Text>
          <Form.Item name="analyticsEnabled" label={t('settings.enable_analytics') || 'Enable Analytics'} valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="gtmId" label={t('settings.gtm_id') || 'GTM ID (e.g., GTM-XXXXXXX)'}>
            <Input placeholder={t('settings.gtm_ph') || 'GTM-XXXXXXX'} />
          </Form.Item>
        </div>

        <div style={{ ...sectionBox, marginBottom: 0 }}>
          <Title level={5} style={{ marginTop: 0, marginBottom: 4 }}>
            {t('settings.pixel_section') || 'Meta (Facebook) Pixel'}
          </Title>
          <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
            {t('settings.pixel_section_hint') || 'Track conversions from the admin interface when enabled.'}
          </Text>
          <Form.Item name="pixelEnabled" label={t('settings.enable_pixel') || 'Enable Meta Pixel'} valuePropName="checked">
            <Switch />
          </Form.Item>
          <Form.Item name="pixelId" label={t('settings.pixel_id') || 'Meta Pixel ID'} style={{ marginBottom: 0 }}>
            <Input placeholder={t('settings.pixel_ph') || '1234567890'} />
          </Form.Item>
        </div>

        <FormActions>
          <Button type="primary" htmlType="submit" loading={loading} size="large">
            {t('common.save') || 'Save'}
          </Button>
        </FormActions>
      </Form>
    </div>
  )

  const privateEventsTab = (
    <div style={tabPaneWrap}>
      <Form
        form={privateEventTermsForm}
        layout="vertical"
        requiredMark="optional"
        onFinish={async ({ terms: termItems, ...pricing }: { terms?: Array<{ value?: string }> } & Partial<PrivateEventTermsConfig>) => {
          setPrivateEventTermsLoading(true)
          try {
            const terms = (termItems || [])
              .map((item) => item?.value?.trim() || '')
              .filter(Boolean)
            await updatePrivateEventTermsConfig({ ...pricing, terms })
            privateEventTermsForm.setFieldsValue({
              terms: terms.map((term) => ({ value: term })),
            })
            message.success('تم حفظ شروط وأحكام المناسبات الخاصة')
          } catch (e: any) {
            message.error(e?.message || 'فشل في حفظ شروط وأحكام المناسبات الخاصة')
          } finally {
            setPrivateEventTermsLoading(false)
          }
        }}
      >
        <div style={sectionBox}>
          <Title level={5} style={{ marginTop: 0, marginBottom: 4 }}>
            {t('settings.private_event_pricing')}
          </Title>
          <Text type="secondary" style={{ display: 'block', marginBottom: 20 }}>
            {t('settings.private_event_pricing_hint')}
          </Text>
          <Row gutter={[16, 0]}>
            {(
              [
                ['maxPersons', 'settings.private_event_max_persons', 1, 0],
                ['includedPersons', 'settings.private_event_included_persons', 0, 0],
                ['extraPersonPrice', 'settings.private_event_extra_person_price', 0, 2],
                ['baseHallRentalPrice', 'settings.private_event_hall_price', 0, 2],
                ['depositPercentage', 'settings.private_event_deposit_percentage', 0, 2],
              ] as const
            ).map(([name, label, min, precision]) => (
              <Col xs={24} sm={12} md={8} key={name}>
                <Form.Item name={name} label={t(label)} rules={[{ required: true }]}>
                  <InputNumber
                    min={min}
                    max={name === 'depositPercentage' ? 100 : undefined}
                    precision={precision}
                    style={{ width: '100%' }}
                  />
                </Form.Item>
              </Col>
            ))}
          </Row>
        </div>

        <div style={{ ...sectionBox, marginBottom: 0 }}>
          <Title level={5} style={{ marginTop: 0, marginBottom: 4 }}>
            شروط وأحكام المناسبات الخاصة
          </Title>
          <Text type="secondary" style={{ display: 'block', marginBottom: 20 }}>
            تُعرض للمستخدمين عند حجز مناسبة خاصة. أضِف البنود بالترتيب الذي يجب أن يظهر به في التطبيق.
          </Text>
          <Form.List name="terms">
            {(fields, { add, remove }) => (
              <Space direction="vertical" style={{ width: '100%' }} size={12}>
                {fields.map((field, index) => (
                  <Row key={field.key} gutter={[12, 0]} align="top" wrap={false}>
                    <Col flex="auto" style={{ minWidth: 0 }}>
                      <div
                        style={{
                          padding: 16,
                          background: 'var(--background-card)',
                          border: '1px solid var(--border-color)',
                          borderRadius: 'var(--radius-md)',
                        }}
                      >
                        <Form.Item
                          {...field}
                          name={[field.name, 'value']}
                          label={`البند ${index + 1}`}
                          style={{ marginBottom: 0 }}
                        >
                          <Input.TextArea rows={2} placeholder="اكتب بندًا من الشروط أو الأحكام" />
                        </Form.Item>
                      </div>
                    </Col>
                    <Col flex="none">
                      <Button
                        danger
                        type="text"
                        icon={<DeleteOutlined />}
                        onClick={() => remove(field.name)}
                        aria-label={`حذف البند ${index + 1}`}
                        style={{ marginTop: 36 }}
                      />
                    </Col>
                  </Row>
                ))}

                <Button icon={<PlusOutlined />} onClick={() => add({ value: '' })} block type="dashed">
                  إضافة بند
                </Button>
              </Space>
            )}
          </Form.List>
        </div>

        <FormActions>
          <Button type="primary" htmlType="submit" loading={privateEventTermsLoading} size="large">
            حفظ الشروط
          </Button>
        </FormActions>
      </Form>
    </div>
  )

  const appVersionTab = (
    <div style={tabPaneWrap}>
      <Form
        form={appVersionForm}
        layout="vertical"
        requiredMark="optional"
        onFinish={async (values: any) => {
          setAppVersionLoading(true)
          try {
            await updateAppVersionConfig({
              enabled: !!values.enabled,
              serverEnforced: !!values.serverEnforced,
              blockLegacy: !!values.blockLegacy,
              minRequiredVersionAndroid: (values.minRequiredVersionAndroid || '0.0.0').trim(),
              minRequiredVersionIos: (values.minRequiredVersionIos || '0.0.0').trim(),
              androidStoreUrl: (values.androidStoreUrl || '').trim(),
              iosStoreUrl: (values.iosStoreUrl || '').trim(),
              message: (values.message || '').trim(),
            })
            message.success('تم حفظ إعدادات التحديث الإجباري')
          } catch (e: any) {
            message.error(e?.message || 'فشل في حفظ إعدادات التحديث الإجباري')
          } finally {
            setAppVersionLoading(false)
          }
        }}
      >
        <div style={sectionBox}>
          <Title level={5} style={{ marginTop: 0, marginBottom: 4 }}>
            التحديث الإجباري للتطبيق
          </Title>
          <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
            عند التفعيل، أي مستخدم نسخته أقل من الحد الأدنى لن يستطيع فتح التطبيق حتى يُحدّثه من المتجر.
          </Text>
          <Form.Item
            name="enabled"
            label="تفعيل التحديث الإجباري"
            valuePropName="checked"
          >
            <Switch />
          </Form.Item>
          <Row gutter={[16, 0]}>
            <Col xs={24} sm={12}>
              <Form.Item
                name="minRequiredVersionAndroid"
                label="أقل نسخة مطلوبة (Android)"
                rules={[
                  {
                    pattern: /^\d+(\.\d+){0,2}$/,
                    message: 'الصيغة يجب أن تكون مثل 2.1.0',
                  },
                ]}
              >
                <Input placeholder="2.1.0" />
              </Form.Item>
            </Col>
            <Col xs={24} sm={12}>
              <Form.Item
                name="minRequiredVersionIos"
                label="أقل نسخة مطلوبة (iOS)"
                rules={[
                  {
                    pattern: /^\d+(\.\d+){0,2}$/,
                    message: 'الصيغة يجب أن تكون مثل 2.1.0',
                  },
                ]}
              >
                <Input placeholder="2.1.0" />
              </Form.Item>
            </Col>
          </Row>
        </div>

        <div style={sectionBox}>
          <Title level={5} style={{ marginTop: 0, marginBottom: 4 }}>
            الفرض من جهة السيرفر
          </Title>
          <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
            يرفض السيرفر طلبات النسخ القديمة مباشرةً (HTTP 426)، حتى النسخ التي لا تحتوي على شاشة التحديث.
          </Text>
          <Form.Item
            name="serverEnforced"
            label="تفعيل الفرض من جهة السيرفر"
            valuePropName="checked"
          >
            <Switch />
          </Form.Item>
          <Form.Item
            name="blockLegacy"
            label="حجب النسخ القديمة جدًا بدون هوية"
            valuePropName="checked"
            extra="النسخ القديمة لا ترسل هوية الإصدار، فستُحجب برسالة خطأ عامة وليس بشاشة تحديث منسّقة. فعّلها بعد التأكد من انتشار النسخة الجديدة."
            style={{ marginBottom: 0 }}
          >
            <Switch />
          </Form.Item>
        </div>

        <div style={sectionBox}>
          <Title level={5} style={{ marginTop: 0, marginBottom: 4 }}>
            روابط المتاجر
          </Title>
          <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
            الرابط الذي يُفتح عند الضغط على زر "تحديث الآن" داخل التطبيق.
          </Text>
          <Form.Item name="androidStoreUrl" label="رابط Google Play">
            <Input placeholder="https://play.google.com/store/apps/details?id=..." />
          </Form.Item>
          <Form.Item name="iosStoreUrl" label="رابط App Store" style={{ marginBottom: 0 }}>
            <Input placeholder="https://apps.apple.com/app/id..." />
          </Form.Item>
        </div>

        <div style={{ ...sectionBox, marginBottom: 0 }}>
          <Title level={5} style={{ marginTop: 0, marginBottom: 4 }}>
            رسالة مخصصة (اختياري)
          </Title>
          <Text type="secondary" style={{ display: 'block', marginBottom: 16 }}>
            تُعرض بدل النص الافتراضي في شاشة التحديث. اترُكها فارغة لاستخدام النص الافتراضي.
          </Text>
          <Form.Item name="message" style={{ marginBottom: 0 }}>
            <Input.TextArea rows={3} placeholder="مثال: أصدرنا تحديثًا مهمًا، يرجى التحديث للمتابعة." />
          </Form.Item>
        </div>

        <FormActions>
          <Button type="primary" htmlType="submit" loading={appVersionLoading} size="large">
            حفظ الإعدادات
          </Button>
        </FormActions>
      </Form>
    </div>
  )

  const tabLabel = (icon: ReactNode, text: string) => (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      {icon}
      {text}
    </span>
  )

  return (
    <div className="page-container">
      <div className="page-header">
        <div className="page-header-content">
          <div>
            <h1 className="page-title">
              <SettingOutlined style={{ marginInlineEnd: 12 }} />
              {t('settings.title') || 'Settings'}
            </h1>
            <p className="page-subtitle">
              {t('settings.page_subtitle') || 'إدارة التكاملات، التحليلات، وشروط المناسبات الخاصة.'}
            </p>
          </div>
        </div>
      </div>

      <div className="page-content">
        <div className="page-content-inner">
          <Card className="custom-card" styles={{ body: { padding: 0 } }}>
            <Tabs
              defaultActiveKey="analytics"
              size="large"
              tabBarGutter={28}
              tabBarStyle={{ paddingInline: 24, paddingTop: 12, marginBottom: 0 }}
              items={[
                {
                  key: 'analytics',
                  label: tabLabel(<BarChartOutlined />, t('settings.analytics_tab') || 'Analytics'),
                  children: analyticsTab,
                },
                {
                  key: 'sms',
                  label: tabLabel(<MessageOutlined />, t('settings.sms_tab') || 'WhatsApp & OTP'),
                  children: smsOtpTab,
                },
                {
                  key: 'private-events',
                  label: tabLabel(<FileTextOutlined />, 'المناسبات الخاصة'),
                  children: privateEventsTab,
                },
                {
                  key: 'expiry-reminders',
                  label: tabLabel(<BellOutlined />, t('reminders.tab')),
                  children: <ExpiryRemindersTab />,
                },
                {
                  key: 'app-version',
                  label: tabLabel(<MobileOutlined />, 'التحديث الإجباري'),
                  children: appVersionTab,
                },
              ]}
            />
          </Card>
        </div>
      </div>
    </div>
  )
}
