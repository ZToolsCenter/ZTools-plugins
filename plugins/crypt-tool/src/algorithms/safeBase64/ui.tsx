import { useState } from 'react'
import type { AlgorithmProps } from '../../registry/types'
import { Field } from '../../shared'
import ByteCodecPanel from '../ByteCodecPanel'

export default function SafeBase64UI({ direction = 'encode' }: AlgorithmProps) {
  const dir = direction === 'decode' ? 'decode' : 'encode'
  const [stripPadding, setStripPadding] = useState('false')
  const useStripPadding = stripPadding === 'true'

  return (
    <ByteCodecPanel
      direction={dir}
      codecName="Safe Base64"
      encodeText={(input) =>
        window.services.crypt.safeBase64.encode({ input, stripPadding: useStripPadding })}
      encodeBytes={(base64) =>
        window.services.crypt.safeBase64.encodeBytes({ base64, stripPadding: useStripPadding })}
      decodeBytes={(input) => window.services.crypt.safeBase64.decodeBytes({ input })}
      options={
        <Field
          label="去除 Padding"
          help="是否去除尾部的 = 填充字符；去除后更紧凑但不便于部分解码器处理"
          type="select"
          value={stripPadding}
          onChange={setStripPadding}
          options={[
            { value: 'false', label: '保留 =' },
            { value: 'true', label: '去除 =' }
          ]}
        />
      }
    />
  )
}
