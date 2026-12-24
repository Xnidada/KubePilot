import { Button, Divider, Form, Input, InputNumber, Select, Space, Switch } from 'antd'
import { MinusCircleOutlined, PlusOutlined } from '@ant-design/icons'
import type { ContainerDetail } from '../api/workload'
import { readOnlyProbe } from './deploymentEdit'
import './deploymentForm.css'

export default function DeploymentContainerFields({ index, existing }: { index: number; existing?: ContainerDetail[] }) {
  const form = Form.useFormInstance()
  const volumes = Form.useWatch('volumes', { form, preserve: true }) || []
  return (
    <>
      <Divider orientation="left" plain>
        挂载数据卷
      </Divider>
      <Form.List name={[index, 'volume_mounts']}>
        {(fields, { add, remove }) => (
          <>
            {fields.map(({ key, name }) => (
              <div className="kp-volume-mount" key={key}>
                <Form.Item
                  name={[name, 'name']}
                  label="存储卷"
                  rules={[{ required: true, message: '请选择卷' }]}
                >
                  <Select
                    placeholder="先在数据存储中添加"
                    options={volumes
                      .filter((v?: { name?: string }) => v?.name)
                      .map((v: { name: string }) => ({ value: v.name, label: v.name }))}
                  />
                </Form.Item>
                <Form.Item
                  name={[name, 'mount_path']}
                  label="容器目录"
                  rules={[{ required: true, pattern: /^\/.+/, message: '请输入绝对路径' }]}
                >
                  <Input placeholder="/data" />
                </Form.Item>
                <Form.Item name={[name, 'sub_path']} label="卷内子路径">
                  <Input placeholder="可选，如 uploads" />
                </Form.Item>
                <Form.Item label="只读" htmlFor={`containers_${index}_volume_mounts_${name}_read_only`}>
                  <Space>
                    <Form.Item name={[name, 'read_only']} valuePropName="checked" noStyle>
                      <Switch aria-label="只读挂载" />
                    </Form.Item>
                    <Button icon={<MinusCircleOutlined />} aria-label="取消挂载" onClick={() => remove(name)} />
                  </Space>
                </Form.Item>
              </div>
            ))}
            <Button icon={<PlusOutlined />} onClick={() => add()}>
              添加挂载路径
            </Button>
          </>
        )}
      </Form.List>
      <Divider orientation="left" plain>
        健康检查
      </Divider>
      {['liveness', 'readiness'].map((kind) => (
        <div className="kp-probe-fields" key={kind}>
          <Form.Item
            name={[index, kind + '_probe_enabled']}
            label={kind === 'liveness' ? '存活探针' : '就绪探针'}
            valuePropName="checked"
          >
            <Switch />
          </Form.Item>
          <Form.Item noStyle shouldUpdate>
            {({ getFieldValue }) => {
              const value = (suffix: string) => getFieldValue(['containers', index, kind + suffix])
              if (!value('_probe_enabled')) return null
              const container = existing?.find((c) => c.name === getFieldValue(['containers', index, 'name']))
              const probe = kind === 'liveness' ? container?.liveness_probe : container?.readiness_probe
              if (readOnlyProbe(probe)) {
                const label = probe?.probe_type === 'exec' ? '命令' : probe?.probe_type === 'grpc' ? 'gRPC' : '命名端口'
                return <span>保留现有{label}探针，详细配置请在 YAML 中编辑。</span>
              }
              const type = value('_probe_type') || 'http'
              return (
                <>
                  <Form.Item name={[index, kind + '_probe_type']} label="检查方式" initialValue="http">
                    <Select
                      options={[
                        { label: 'HTTP', value: 'http' },
                        { label: 'TCP', value: 'tcp' },
                      ]}
                      style={{ width: 110 }}
                    />
                  </Form.Item>
                  {type === 'http' && (
                    <Form.Item name={[index, kind + '_http_path']} label="路径" initialValue="/">
                      <Input />
                    </Form.Item>
                  )}
                  {type !== 'exec' && (
                    <Form.Item
                      name={[index, kind + '_' + type + '_port']}
                      label="检查端口"
                      initialValue={getFieldValue(['containers', index, 'ports', 0, 'container_port']) || 8080}
                      rules={[{ required: true }]}
                    >
                      <InputNumber min={1} max={65535} />
                    </Form.Item>
                  )}
                </>
              )
            }}
          </Form.Item>
        </div>
      ))}
    </>
  )
}
