(function () {
  'use strict'

  const palettes = [
    ['#101a3e', '#2c5488', '#966485', '#fc9772'],
    ['#1a2041', '#545181', '#c57469', '#ffbc77'],
    ['#0b203e', '#0f586f', '#4996a2', '#f3b888'],
    ['#241c42', '#58375d', '#bd595d', '#feb770'],
    ['#1b1d3b', '#4a4778', '#a86175', '#ffb968']
  ]

  function gradient(id, colors, horizontal = false) {
    const stops = colors.map((color, i) =>
      `<stop offset="${i / (colors.length - 1)}" stop-color="${color}"/>`).join('')
    return `<linearGradient id="${id}" x2="${+horizontal}" y2="${+!horizontal}">${stops}</linearGradient>`
  }

  function defs(index) {
    return `<defs>
      ${gradient('dusk', palettes[index + 1])}
      ${gradient('glass', ['#ffe4a1', '#e79050', '#8f4738'])}
      ${gradient('paint', ['#e95838', '#ab3029', '#59202c'])}
      ${gradient('stripe', ['#98443b', '#ed7145', '#942932'], true)}
      ${gradient('cab', ['#ffe5ad', '#e2b990', '#998094'])}
      ${gradient('windshield', ['#17233b', '#31334b', '#502f39'])}
      ${gradient('moon', ['#fff8d1', '#ffd790'])}
      ${gradient('shade', ['#23355b', '#151b36'])}
      <radialGradient id="glow">
        <stop stop-color="#ffd782" stop-opacity=".95"/>
        <stop offset=".25" stop-color="#ffb263" stop-opacity=".58"/>
        <stop offset="1" stop-color="#ff9960" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="halo">
        <stop stop-color="#fff9da" stop-opacity=".48"/>
        <stop offset="1" stop-color="#ffd879" stop-opacity="0"/>
      </radialGradient>
      <g id="spark"><path d="M0 -7 1 -1 6 0 1 1 0 7 -1 1 -6 0 -1 -1Z" fill="#fff7c9"/></g>
    </defs>`
  }

  function glow(x, y, r, type = 'glow') {
    return `<circle cx="${x}" cy="${y}" r="${r}" fill="url(#${type})"/>`
  }

  function sky(index) {
    // A stable seed keeps all the little windows in place between station stops.
    let seed = 5293
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647
    let stars = ''
    for (let i = 0; i < 132; i++) {
      const x = Math.floor(random() * 1000)
      const y = Math.floor(random() * 195)
      stars += i % 17 === 1
        ? `<use href="#spark" transform="translate(${x} ${y}) scale(.64)" class="flicker"/>`
        : `<circle cx="${x}" cy="${y}" r="${(random() + .24).toFixed(1)}" opacity="${random().toFixed(2)}"/>`
    }
    let blocks = ''
    for (let row = 0; row < 3; row++) {
      for (let x = -10; x < 1010;) {
        const width = 16 + Math.floor(random() * (26 + row * 14))
        const y = Math.floor(216 + row * 34 - random() * (35 + row * 22))
        const color = ['#655072', '#393c60', '#242944'][row]
        const pitch = [6, 8, 11][row]
        blocks += `<path fill="${color}" d="M${x} 336V${y}h5v-5h8v5h${width - 13}V336Z"/>`
        if (random() < .33) {
          blocks += `<path stroke="${color}" stroke-width="1.5" d="M${x + 8} ${y}v-21m-6 6h13"/>
            <circle cx="${x + 8}" cy="${y - 21}" fill="#ff806f" r="1.5" class="flicker"/>`
        }
        for (let top = y + 6; top < 315; top += pitch + 2) {
          for (let left = x + 4; left < x + width - pitch + 2; left += pitch) {
            if (random() < .61) continue
            const light = random()
            blocks += `<rect x="${left}" y="${top}" width="${pitch - 4}" height="${pitch - 5}"
              fill="${light > .65 ? '#ffe08f' : light > .2 ? '#e79068' : '#a3c7da'}" opacity="${row === 0 ? .55 : .95}"/>`
          }
        }
        x += width + Math.floor(random() * 4)
      }
    }
    return `${defs(index)}
      <rect width="1000" height="330" fill="url(#dusk)"/>
      <g fill="#fff4ca">${stars}</g>
      <path d="M317 94l123 -28" stroke="#fff8cb" stroke-opacity=".25"/>
      <circle cx="317" cy="94" r="1.5" fill="#fff6c7"/>
      <g transform="translate(${index < 0 ? 504 : 443} 106)">
        ${glow(0, 0, 151, 'halo')}${glow(0, 0, 77, 'halo')}
        <circle r="48" fill="url(#moon)"/>
        <path fill="#ffd394" opacity=".35" d="M-40-7q8-20 18-9q-4 5 5 5q12 6 0 12q-18 8-23-8M22 13q19-7 9 9l-13 11-8-5Z"/>
      </g>
      <g class="clouds">
        <path fill="#c696aa" opacity=".5" d="M334 92h41q12-3 30-3q17-10 38 0q19-1 26 3h42l-29 3h-95Z
          M487 141h41q13-5 24-3q23-15 49-4q19-1 34 6l69 3h-168Z"/>
        <path fill="#f6ab95" opacity=".58" d="M302 159h59q11-6 33-5q18-8 45 1l55 4Z M610 113l66-4 35 4Z"/>
      </g>
      <path fill="#694f77" d="M0 214L72 184l84 10 50-13 160 28 56-13 30 3 28-7 36 10 71-21 73-6 76 18 85-29 179 45v99H0Z"/>
      ${blocks}
      <rect y="308" width="1000" height="200" fill="#11182d"/>`
  }
  window.MetroSky = { sky, glow }
})()
