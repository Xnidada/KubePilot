import { useState } from 'react'
import { Alert, Button, Input, Modal } from 'antd'
import { RobotOutlined } from '@ant-design/icons'
import { chat } from '../../api/aiops'
import type { Install } from '../../api/apps'
import { readDraft, accessNames } from './logic'
import { useFeature } from './Shared'

export default function ComposeDraft({ apply }: { apply: (draft: Install) => void }) {
  const enabled = useFeature('aiops', 'aiops', 'execute')
  const [open, show] = useState(false)
  const [text, type] = useState('')
  const [busy, wait] = useState(false)
  const [draft, set] = useState<Install>()
  const [error, fail] = useState('')
  if (!enabled) return null
  async function generate() {
    if (!text.trim() || busy) return
    set(undefined)
    fail('')
    wait(true)
    try {
      const r = await chat({
        message: [
          '请为下面描述的单容器应用生成部署草稿。只返回 JSON，不执行命令，不输出凭据。',
          '字段 name 为以字母开头的小写应用名，image 为含版本的镜像，port 为程序监听端口，cpu 为整数毫核，memory 为整数 MiB，persist 为是否保存文件的布尔值。',
          'access 缺省 internal，只在明确要求局域网访问时设为 node。要求持久化时提供容器内绝对路径 mount 和整数 GiB 容量 size。',
          '不确定的安全相关参数不要猜测，不能表示时请说明情况，不要返回 JSON。',
          text,
        ].join('\n'),
      })
      set(readDraft(r.data.content))
    } catch {
      fail('无法生成可用草稿，请核对模型配置和需求，或直接在向导中填写。')
    } finally {
      wait(false)
    }
  }
  function close() {
    show(false)
    type('')
    set(undefined)
    fail('')
  }
  return (
    <>
      <Button icon={<RobotOutlined />} onClick={() => show(true)}>
        用自然语言描述
      </Button>
      <Modal
        title="用 AI 填写镜像和资源规格"
        open={open}
        onCancel={close}
        maskClosable={false}
        closable={!busy}
        footer={
          <>
            <Button disabled={busy} onClick={close}>
              取消
            </Button>
            <Button disabled={!text.trim()} loading={busy} onClick={generate}>
              生成草稿
            </Button>
            <Button
              disabled={!draft || busy}
              type="primary"
              onClick={() => {
                if (draft) apply(draft)
                close()
              }}
            >
              填入向导
            </Button>
          </>
        }
      >
        <p>生成草稿会调用已配置的对话模型。请勿输入密码、密钥和个人信息。</p>
        <Input.TextArea
          rows={4}
          maxLength={800}
          disabled={busy}
          placeholder="例如，部署 Nginx，局域网访问，内存上限 512 MiB，永久保存网站文件。"
          value={text}
          onChange={(e) => {
            type(e.target.value)
            set(undefined)
          }}
        />
        {error && <Alert type="warning" message={error} />}
        {draft && (
          <div className="kp-summary">
            <p>
              {draft.name} · {draft.image} · {draft.port} · {accessNames[draft.access]}
            </p>
            <p>
              单实例 · {draft.resources.cpu} 毫核 · {draft.resources.memory} MiB
            </p>
            <p>
              {draft.storage
                ? `新建独占卷 ${draft.storage.size} GiB → ${draft.storage.mount}`
                : '不保存容器文件'}
            </p>
            <p>仅替换名称、镜像、端口、资源、网络和存储选项。不会直接发布。请核对镜像来源和挂载路径。</p>
          </div>
        )}
      </Modal>
    </>
  )
}
