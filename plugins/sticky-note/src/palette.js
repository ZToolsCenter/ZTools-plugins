export const palette = [
  { title: '绿色', body: '#c1f3bd', header: '#adeea8' },
  { title: '紫色', body: '#d3bdf3', header: '#bfa8e6' },
  { title: '红色', body: '#f3cbbd', header: '#e7b2a1' },
  { title: '蓝色', body: '#bdd7f3', header: '#9bc1e6' },
  { title: '黄色', body: '#f3f0bd', header: '#e6de9c' },
]

export function applyOpacity(hex, opacity) {
  return hex + Math.round(opacity * 255).toString(16).padStart(2, '0')
}

export function normalizeHexColor(input) {
  const hex = input.trim().toLowerCase().replace(/^#/, '')
  if (/^[0-9a-f]{6}$/.test(hex)) return '#' + hex
  if (/^[0-9a-f]{3}$/.test(hex)) return '#' + [...hex].map(digit => digit.repeat(2)).join('')
  return ''
}

function colorChannels(hex) {
  return [1, 3, 5].map(index => Number.parseInt(hex.slice(index, index + 2), 16))
}

export function getNoteColors(hex) {
  const preset = palette.find(color => color.body === hex)
  if (preset) return preset

  const header = '#' + colorChannels(hex)
    .map(channel => Math.floor(channel * .88).toString(16).padStart(2, '0'))
    .join('')
  return { body: hex === '#000000' ? '#121212' : hex, header }
}

export function isDarkColor(hex) {
  const [red, green, blue] = colorChannels(hex).map(value => {
    const channel = value / 255
    return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4
  })
  return .2126 * red + .7152 * green + .0722 * blue < .179
}
