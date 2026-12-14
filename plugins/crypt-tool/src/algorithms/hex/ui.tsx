import type { AlgorithmProps } from '../../registry/types'
import ByteCodecPanel from '../ByteCodecPanel'

export default function HexUI({ direction = 'encode' }: AlgorithmProps) {
  const dir = direction === 'decode' ? 'decode' : 'encode'
  return (
    <ByteCodecPanel
      direction={dir}
      codecName="Hex"
      encodeText={(input) => window.services.crypt.hex.encode(input)}
      encodeBytes={(base64) => window.services.crypt.hex.encodeBytes(base64)}
      decodeBytes={(input) => window.services.crypt.hex.decodeBytes(input)}
    />
  )
}
