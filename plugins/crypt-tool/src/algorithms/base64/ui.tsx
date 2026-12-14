import type { AlgorithmProps } from '../../registry/types'
import ByteCodecPanel from '../ByteCodecPanel'

export default function Base64UI({ direction = 'encode' }: AlgorithmProps) {
  const dir = direction === 'decode' ? 'decode' : 'encode'
  return (
    <ByteCodecPanel
      direction={dir}
      codecName="Base64"
      supportsDataUrl
      encodeText={(input) => window.services.crypt.base64.encode(input)}
      encodeBytes={(base64) => window.services.crypt.base64.encodeBytes(base64)}
      decodeBytes={(input) => window.services.crypt.base64.decodeBytes(input)}
    />
  )
}
