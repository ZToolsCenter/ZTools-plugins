import { useState } from 'react'
import type { AlgorithmProps } from '../../registry/types'
import { Field } from '../../shared'
import ByteCodecPanel from '../ByteCodecPanel'

export default function Base32UI({ direction = 'encode' }: AlgorithmProps) {
  const dir = direction === 'decode' ? 'decode' : 'encode'
  const [padding, setPadding] = useState('true')
  const usePadding = padding === 'true'

  return (
    <ByteCodecPanel
      direction={dir}
      codecName="Base32"
      encodeText={(input) => window.services.crypt.base32.encode({ input, padding: usePadding })}
      encodeBytes={(base64) => window.services.crypt.base32.encodeBytes({ base64, padding: usePadding })}
      decodeBytes={(input) => window.services.crypt.base32.decodeBytes({ input })}
      options={
        <Field
          label="Padding 填充"
          help="编码时是否在尾部补 = 以保证长度为 8 的倍数"
          type="select"
          value={padding}
          onChange={setPadding}
          options={[
            { value: 'true', label: '保留 =' },
            { value: 'false', label: '去除 =' }
          ]}
        />
      }
    />
  )
}
