import { Checkbox, Form, Select } from 'antd'
import { useTranslation } from 'react-i18next'

type Branch = { id: string; name_en: string; status?: string }

type BranchTargetsFieldProps = {
  branches?: Branch[]
  label: string
  placeholder: string
}

// Create-mode branch picker: several branches, or every active branch at once.
export default function BranchTargetsField({ branches, label, placeholder }: BranchTargetsFieldProps) {
  const { t } = useTranslation()
  const form = Form.useFormInstance()
  const selected: string[] = Form.useWatch('branchIds', form) || []
  const activeIds = (branches || []).filter((b) => b.status === 'active').map((b) => b.id)
  const allActive = activeIds.length > 0 && selected.length === activeIds.length && activeIds.every((id) => selected.includes(id))

  return (
    <Form.Item label={label} htmlFor="branchIds" required>
      <Form.Item name="branchIds" noStyle rules={[{ required: true, message: placeholder }]}>
        <Select
          mode="multiple"
          placeholder={placeholder}
          options={(branches || []).map((b) => ({ value: b.id, label: b.name_en }))}
        />
      </Form.Item>
      <Checkbox
        style={{ marginTop: 8 }}
        checked={allActive}
        onChange={(e) => form.setFields([{ name: 'branchIds', value: e.target.checked ? activeIds : [], errors: [] }])}
      >
        {t('offers.all_branches')}
      </Checkbox>
    </Form.Item>
  )
}
