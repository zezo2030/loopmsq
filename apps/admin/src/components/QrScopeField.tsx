import { Form, Select } from 'antd'
import { useTranslation } from 'react-i18next'

type QrScope = 'own' | 'all' | 'group'

/** Form values <-> the API's qrBranchIds (null = own branch, ['*'] = every branch). */
export const qrScopeToForm = (ids?: string[] | null): { qrScope: QrScope; qrGroup: string[] } =>
  !ids?.length
    ? { qrScope: 'own', qrGroup: [] }
    : ids.includes('*')
      ? { qrScope: 'all', qrGroup: [] }
      : { qrScope: 'group', qrGroup: ids }

export const qrScopeFromForm = (v: { qrScope?: QrScope; qrGroup?: string[] }): string[] | null =>
  v.qrScope === 'all' ? ['*'] : v.qrScope === 'group' ? v.qrGroup || [] : null

export default function QrScopeField({ branches }: { branches?: { id: string; name_en: string }[] }) {
  const { t } = useTranslation()
  const scope = Form.useWatch('qrScope')
  return (
    <>
      <Form.Item name="qrScope" label={t('qrScope.label')} extra={t('qrScope.hint')} initialValue="own">
        <Select
          options={[
            { value: 'own', label: t('qrScope.own') },
            { value: 'all', label: t('qrScope.all') },
            { value: 'group', label: t('qrScope.group') },
          ]}
        />
      </Form.Item>
      {scope === 'group' && (
        <Form.Item
          name="qrGroup"
          label={t('qrScope.branches')}
          rules={[{ required: true, type: 'array', min: 1, message: t('qrScope.branches_required') }]}
        >
          <Select mode="multiple" options={(branches || []).map((b) => ({ value: b.id, label: b.name_en }))} />
        </Form.Item>
      )}
    </>
  )
}
