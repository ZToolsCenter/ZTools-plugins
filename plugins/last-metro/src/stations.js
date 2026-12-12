(function () {
  'use strict'

  const { sky, glow } = window.MetroSky

  function apartment(stop, result) {
    let building = ''
    for (let floor = 0; floor < 4; floor++) {
      for (let n = 0; n < 4; n++) {
        const x = 548 + n * 97
        const y = 108 + floor * 64
        const live = (floor === 0 && n === 1) || (stop === 1 && result && n === 0)
        building += `<g transform="translate(${x} ${y})">
          <rect width="66" height="48" fill="#171c32"/>
          <rect x="4" y="4" width="58" height="42" fill="${live ? 'url(#glass)' : '#3e435e'}"/>
          ${live ? glow(31, 20, 85) : ''}
          <path d="M5 4h14L9 29l7 16H5ZM61 4H49l7 30-4 11h9Z" fill="${live ? '#c75f47' : '#292e49'}"/>
          <path d="M33 0v47M0 16h66" stroke="#26243b" stroke-width="3"/>
          <path d="M-10 51H79" stroke="#141930" stroke-width="5"/>
         </g>`
      }
    }
    return `<path d="M522 340V91H919V340M570 98V54h69v44M709 91V78h170v14" fill="#29283f"/>
      <path d="M508 94h421M566 56h76" stroke="#15192f" stroke-width="7"/>
      <path d="M749 78v-44m-19 4h42m-51 9h41M541 90V63h-27" fill="none" stroke="#16192e" stroke-width="3"/>
      ${building}
      <path d="M409 99Q634 216 987 145" fill="none" stroke="#141c2d" stroke-width="2"/>
      ${stop === 0
        ? `<g class="laundry">
            <path d="M724 167l23 7 30-1 23-10 32 18-13 28-16-6 3 73-78 3 3-74-16 6-15-21Z"
              fill="#f3cfaa" stroke="#c79d91" stroke-width="2"/>
            <path d="M727 167l22 30 15-15 17 14 17-32-27 12Z" fill="#304064"/>
            <path d="M714 208l-12-19m122 18 8-21m-106 78 80-4" stroke="#394664" stroke-width="5"/>
            <path d="M735 160l3 17m47-20 2 17" stroke="#a46248" stroke-width="6"/>
            <rect x="770" y="201" width="19" height="13" fill="#c17365"/>
            <path d="M847 159l42-6 14 63-49 7Z" fill="#bf6347"/>
          </g>`
        : `<path d="M921 86v230M921 125h-139v46" stroke="#151832" stroke-width="7" fill="none"/>
          ${glow(782, 191, 116)}
          <path d="M747 185q35-51 70 0Z" fill="#782d2e"/><circle cx="782" cy="191" r="11" fill="#ffe7a0"/>
          <path d="M811 185v58" stroke="#c68b59"/><circle cx="811" cy="244" r="4" fill="#ffb673"/>`}
      <path d="M413 311h587v95H413Z" fill="#141c31"/>`
  }

  function echo(stop) {
    let pillars = ''
    for (let i = 4; i > 0; i--) {
      const scale = 1 / i
      pillars += `<g transform="translate(510 284) scale(${scale})">
        <path d="M391 34V-159L258-226H476" fill="none" stroke="#19243a" stroke-width="18"/>
        <path d="M223-197h70" stroke="#ffe3a2" stroke-width="9"/>
        ${glow(256, -195, 67, 'halo')}</g>`
    }
    return `<path d="M440 309L697 245 1000 213V340L800 383Z" fill="#30526a"/>
      <path d="M519 283l481 47v25Z" fill="#f8b85f"/>
      <path d="M515 285L1000-19V45L820 127Z" fill="#14233d"/>${pillars}
      <path d="M439 309L987 152m-133-40v177m-158-95v103m-82-70v66" stroke="#101d34" stroke-width="7"/>
      ${stop === 0 ? `
        <g transform="translate(724 149)">
          <rect width="153" height="60" rx="3" fill="#f5dda1"/>
          <text fill="#152f40" x="77" y="33" text-anchor="middle" font-size="21" letter-spacing="3">空站台</text>
          <path d="M0 49h153" stroke="#457a88" stroke-width="8"/>
          <path d="M15 60v107m122-107v117" stroke="#1c263b" stroke-width="6"/>
        </g>` : `
        <g transform="translate(636 146)">
          <path d="M45 47V18Q45 6 57 6H175Q185 6 185 18V36" stroke="#211e2e" stroke-width="12" fill="none"/>
          <rect y="32" width="228" height="118" rx="8" fill="#12172b"/>
          <rect x="3" y="35" width="222" height="107" rx="7" fill="#b58665"/>
          <rect x="13" y="45" height="26" width="201" fill="#362437"/>
          <path d="M21 58h150" stroke="#f3c770" stroke-dasharray="1 5" stroke-width="10"/>
          <rect x="26" y="79" width="111" height="54" fill="#46343c" rx="5"/>
          <rect x="41" y="89" width="81" height="29" fill="#e9bd7e" rx="3"/>
          <path d="M60 103h45" stroke="#92654d" stroke-width="10"/>
          <circle cx="58" cy="103" r="8" fill="#201d2c"/><circle cx="106" cy="103" r="8" fill="#201d2c"/>
          <circle cx="175" cy="103" r="25" fill="#644044" stroke="#362439" stroke-width="5"/>
          <path d="M155 103h40" stroke="#271f32" stroke-width="32" stroke-dasharray="2 4"/>
          <circle cx="200" cy="57" r="5" fill="#ff9462" class="flicker"/>${glow(200, 57, 24)}
        </g>`}
    `
  }

  function food(stop, home) {
    let lanterns = ''
    for (const x of [560, 876]) {
      lanterns += `<g transform="translate(${x} 144)">
        <path d="M0 0V49" stroke="#432636" stroke-width="4"/>
        ${glow(0, 44, 91)}
        <rect x="-23" y="13" width="46" height="64" rx="20" fill="#e95734"/>
        <path d="M-12 12h24M-12 77h24" stroke="#442038" stroke-width="7"/>
        <path d="M-22 32h44m-45 29h45" stroke="#fc8a4d" stroke-width="3"/>
        <text y="53" text-anchor="middle" font-size="22" fill="#ffe7a1" font-weight="700">面</text>
      </g>`
    }
    return `<path d="M523 296l27-191h333l22 191Z" fill="#562e38"/>
      <path d="M565 134h300v151H565Z" fill="url(#glass)"/>
      <path d="M568 135v142m68-142v150m71-150v151m71-151v151m70-151v151M574 194h290"
        stroke="#743338" stroke-width="5" fill="none"/>
      <path d="M567 275v69m290-69v69" stroke="#462536" stroke-width="10"/>
      <path d="M508 148l42-53h339l45 53Z" fill="#922d34"/>
      <path d="M514 142l29-40h351l34 40" fill="none" stroke="#ff8b54" stroke-width="5"/>
      <path d="M586 145h265" stroke="#f6c581" stroke-width="74" stroke-dasharray="48 6"/>
      <text x="728" y="156" font-size="28" fill="#8d3029" letter-spacing="26" text-anchor="middle" font-weight="700">夜里见</text>
      <path d="M544 266h349" stroke="#382335" stroke-width="23"/>
      <path d="M536 254h361" stroke="#f6ab63" stroke-width="8"/>
      ${lanterns}
      <path d="M634 250l-6-20q0-7 6-7h31q4 1 4 8l-4 19Z" fill="#8f4951"/>
      <path d="M636 219q-9-10 0-21m15 22q-5-10 3-21" fill="none" stroke="#fff1bf" stroke-width="4" class="steam"/>
      <path d="M572 304h88m106 0h88M585 309l-6 47m67-47 7 47m126-47-6 47m67-47 7 47" stroke="#8e463a" stroke-width="11"/>
      ${stop === 1 || home ? `<g transform="translate(746 245)">
        <path d="M-43-24h86q-7 28-43 28t-43-28Z" fill="#e3bb9a"/>
        <ellipse cy="-24" rx="43" ry="7" fill="#ffc976"/>
        <path d="M-38-17h76" stroke="#405675" stroke-width="4"/>
        <path d="M6-24l43-48M15-24l42-45" stroke="#552538" stroke-width="4"/>
        <path d="M-20-35q-10-11 0-21M-6-35q-8-11 0-28" stroke="#ffe6b3" stroke-width="4" fill="none" class="steam"/>
      </g>` : ''}`
  }

  function scene(line, stop, answer) {
    const background = sky(line)
    const front = line === -1 ? window.MetroTrain()
      : line === 0 ? apartment(stop, answer)
      : line === 1 ? echo(stop)
      : food(stop, line === 3)
    return `<svg xmlns="http://www.w3.org/2000/svg" focusable="false"
      viewBox="0 0 1000 418" preserveAspectRatio="none">${background}${front}</svg>`
  }
  window.MetroScene = scene
})()
