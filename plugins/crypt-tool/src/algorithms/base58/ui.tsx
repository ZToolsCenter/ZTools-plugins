import { useState } from 'react'
import type { AlgorithmProps } from '../../registry/types'
import { Field } from '../../shared'
import { runCodec, showError, showData } from '../codec'
import ByteCodecPanel from '../ByteCodecPanel'

type Variant = 'base58' | 'base58check'

export default function Base58UI({ direction = 'encode' }: AlgorithmProps) {
  const [variant, setVariant] = useState<Variant>('base58')
  const [input, setInput] = useState('')
  const [output, setOutput] = useState('')
  const [error, setError] = useState('')

  const isCheck = variant === 'base58check'
  const isEncode = direction === 'encode'
  const dir = direction === 'decode' ? 'decode' : 'encode'

  const switchVariant = (next: Variant) => {
    setVariant(next)
    setOutput('')
    setError('')
  }

  const runCheck = () => {
    if (isEncode) {
      const r = runCodec(() => window.services.crypt.base58check.encode({ input }))
      setError(showError(r))
      setOutput(showData(r))
      return
    }

    const r = runCodec(() => window.services.crypt.base58check.decode({ input })) as
      | { ok: true; data: { valid: boolean; data: string } }
      | { ok: false; error: string }

    setError(showError(r))
    if (r.ok) {
      setOutput(`校验：${r.data.valid ? '通过' : '失败'}\n数据 Hex：${r.data.data}`)
    } else {
      setOutput('')
    }
  }

  const checkInputLabel = isEncode ? 'Hex 数据' : 'Base58check 地址'
  const checkInputHelp = isEncode
    ? '十六进制编码的 payload（含可选版本前缀）'
    : '含 4 字节校验和的 Base58check 编码'
  const checkOutputLabel = isEncode ? 'Base58check 地址' : '校验结果'
  const checkOutputHelp = isEncode
    ? '含 4 字节校验和的 Base58 编码'
    : '校验结果与还原后的十六进制数据'

  return (
    <>
      <div className="ct-tabs">
        <button
          type="button"
          className={`ct-tab ${!isCheck ? 'on' : ''}`}
          onClick={() => switchVariant('base58')}
        >
          Base58
        </button>
        <button
          type="button"
          className={`ct-tab ${isCheck ? 'on' : ''}`}
          onClick={() => switchVariant('base58check')}
        >
          Base58check
        </button>
      </div>

      {isCheck ? (
        <>
          <div className="ct-input-zone">
            <div className="ct-zone-label">输入</div>
            <div className="ct-grid2">
              <Field
                label={checkInputLabel}
                help={checkInputHelp}
                type="textarea"
                value={input}
                onChange={setInput}
                copyable
              />
            </div>
          </div>
          <div className="ct-actions">
            <button type="button" className="ct-btn ct-btn-primary" onClick={runCheck}>
              {isEncode ? '编码' : '解码'}
            </button>
          </div>
          <div className="ct-output-zone">
            <div className="ct-zone-label">输出</div>
            <Field
              label={checkOutputLabel}
              help={checkOutputHelp}
              type="textarea"
              value={output}
              onChange={() => {}}
              readOnly
              variant="output"
              copyable
            />
          </div>
          {error ? <div className="ct-field-error">{error}</div> : null}
        </>
      ) : (
        <ByteCodecPanel
          direction={dir}
          codecName="Base58"
          actionLabel={isEncode ? '编码' : '解码'}
          encodeText={(value) => window.services.crypt.base58.encode({ input: value })}
          encodeBytes={(base64) => window.services.crypt.base58.encodeBytes({ base64 })}
          decodeBytes={(value) => window.services.crypt.base58.decodeBytes({ input: value })}
        />
      )}
    </>
  )
}
