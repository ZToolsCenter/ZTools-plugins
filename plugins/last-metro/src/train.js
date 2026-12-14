(function () {
  'use strict'

  const { glow } = window.MetroSky

  function railway() {
    let track = ''
    for (const x of [45, 207, 485, 830, 1050, 1310]) {
      track += `<path d="M305 298L${x} 430l13 1Z" fill="#947980"/>`
    }
    for (let y = 302; y < 430; y += 3 + (y - 302) / 4) {
      track += `<path d="M0 ${y}h1000" stroke="#080f22" stroke-width="${(y - 300) / 15}"/>`
    }
    let poles = ''
    for (const [x, y, scale] of [[969, 19, 1.7], [655, 112, .92], [471, 178, .62], [393, 220, .44]]) {
      poles += `<g transform="translate(${x} ${y}) scale(${scale})" fill="none" stroke="#141d38">
        <path d="M0 -26v258M-8 -26v258M-27 0h49M-37 18h56M-8 57l-28-39M-2 0l-4 18"
          stroke-width="4"/>
        <path d="M-5-10h6M-19-5v8M12-5v8M-28 12v8M6 13v8" stroke-width="6"/>
        <path d="M-3 19V206" stroke-width="4" stroke="#46415d"/>
      </g>`
    }
    return `<path d="M0 289h1000v151H0" fill="#161d33"/>${track}
      <path d="M0 283h283L0 340" fill="#504a61"/>
      <path d="M0 307l283-23L0 322" fill="#e3a461"/>
      <path d="M0 292h196l-196 8M1000 331l-91-6 91 17" fill="#ef9954"/>
      ${poles}
      <g stroke="#141b34" fill="none">
        <path d="M1010-14Q839 83 652 111Q565 153 470 177L391 220L290 269M1010 13Q809 93 650 113
        M999 50Q819 115 645 130L470 189L390 228L292 276M968 13Q842 32 669-21" stroke-width="2.7"/>
        <path d="M1011 42Q815 105 640 125Q550 168 452 192L292 272M999 71Q840 122 650 143M783 70v29M871 35v42M559 146v15" stroke-width="1.4"/>
      </g>`
  }

  function carriage(x, end) {
    // The car edges, window frames and door jambs share one vanishing point.
    const top = p => 287 - (p - 235) * .302
    const bottom = p => 297 + (p - 235) * .111
    const h = (p, fraction) => top(p) * (1 - fraction) + bottom(p) * fraction
    function panel(a, b, from, to, fill, stroke = 'none') {
      return `<path d="M${a} ${h(a, from)}L${b} ${h(b, from)}V${h(b, to)}L${a} ${h(a, to)}Z" fill="${fill}" stroke="${stroke}"/>`
    }
    let wall = panel(x, end, 0, 1.03, '#962d2e') + panel(x, end, .1, .77, '#cf996f')
    wall += panel(x, end, .013, .06, '#e9835a') + panel(x, end, .66, .73, '#99402c')
    wall += panel(x, end, .92, .94, '#f07247') + panel(x, end, .98, 1.06, '#4a2130')
    const offset = part => x + part * (end - x) / 100
    for (const [start, stop, door] of [[2, 15, true], [17, 37], [39, 56, true], [58, 78], [80, 98, true]]) {
      const a = offset(start)
      const b = offset(stop)
      const m = (a + b) / 2
      if (door) {
        wall += panel(a, b, .11, .98, '#823735', '#47243a')
        wall += panel(a + 1, b - 1, .15, .75, '#cb855b')
      }
      wall += panel(a + 1, b - 1, .188, .58, '#452e39')
      if (b - a > 5) {
        wall += panel(a + 2, b - 2, .212, .558, 'url(#glass)')
        wall += panel(a + 2, b - 2, .243, .269, '#fff2bb')
        if (door) wall += panel(m - 1, m + 1, .13, .97, '#5d323c')
        else {
          wall += panel(m, m + 1.8, .21, .58, '#602f35')
          wall += `<circle cx="${m - 6}" cy="${h(m, .49)}" r="${(b - a) * .087}" fill="#58333a"/>`
        }
      }
    }
    return wall
  }

  function engine() {
    return `<g>
      <path d="M475 233L704 128H822Q866 127 881 163L687 185 452 245Z" fill="#303246"/>
      <path d="M538 202l5-22 76-26 8 14-66 28Zm87-38 5-21 71-18h45v13Z" fill="#393648"/>
      <path d="M576 178l54-54-42-4 69-7-24 11 23 19m-80-22h87" fill="none" stroke="#151b32" stroke-width="4"/>
      <path d="M250 289L670 149L895 183 890 377 659 374 250 305" fill="#0b1022"/>
      ${carriage(266, 308)}${carriage(311, 409)}${carriage(415, 683)}
      <path d="M680 357L879 368V287H675Z" fill="#070d1c"/>
      <path d="M660 176Q661 145 689 141L845 143Q878 143 883 175L895 335Q896 350 881 351L679 347Q663 347 662 329Z"
        fill="url(#paint)" stroke="#702f3a" stroke-width="3"/>
      <path d="M667 171Q672 148 696 148L842 150Q871 151 878 175L887 280 666 276Z" fill="url(#cab)"/>
      <path d="M673 165Q679 151 698 151L841 153Q865 153 871 168L876 181 671 178Z" fill="#8f3933"/>
      <rect x="730" y="155" width="90" height="22" rx="3" fill="#191728"/>
      <text x="777" y="171" fill="#ffcb72" font-size="14" letter-spacing="4" text-anchor="middle" font-weight="700">末班车</text>
      <path d="M677 187l66 1 1 76-68-1ZM806 189l63 1 6 76-68-1Z"
        fill="url(#windshield)" stroke="#42303a" stroke-width="5" stroke-linejoin="round"/>
      <path d="M680 191h59v9l-59-1ZM809 192h57l1 7h-58Z" fill="#f4b678"/>
      <path d="M684 198h54v3h-54ZM810 198h54v4h-54Z" fill="#ffe0a6"/>
      <path d="M682 204h55v3h-55ZM811 205h56v3h-56Z" fill="#a97864"/>
      <path d="M687 200v51m42-51v51m87-48v53m39-54v55" stroke="#94705e" stroke-width="2"/>
      <path d="M683 227l52-22v17l-52 22ZM813 232l55-24v10l-55 23Z" fill="#afbde4" opacity=".18"/>
      <path d="M828 260q-1-13 8-17q-8-8-4-16l-5-2 2-3 21-1 3 6-4 2q3 7-3 13q11 3 12 20Z" fill="#10182b"/>
      <path d="M678 255h66M808 257h64M698 262l18-29m115 30 17-28" stroke="#131729" stroke-width="4"/>
      <path d="M752 185l44 1 4 145-48-1Z" fill="#d6ad85" stroke="#853d38" stroke-width="3"/>
      <path d="M758 194l32 1 2 67-34-1Z" fill="url(#windshield)" stroke="#513238" stroke-width="3"/>
      <path d="M759 198h30v7h-30Z" fill="#ffd992"/>
      <path d="M752 278l47 1 1 51h-48Z" fill="#c33c2f"/>
      <path d="M661 285l227 5M661 320l228 6" stroke="#fa8758" stroke-width="2"/>
      <path d="M665 335l228 5-3 10-222-5Z" fill="#66253a"/>
      <path d="M756 350h43v14h-43ZM749 360h56v9h-56Z" fill="#2e2533"/>
      <path d="M671 350l33 1 5 16h-34ZM850 354l34 1-3 15h-32Z" fill="#1e2133"/>
      <text x="775" y="313" text-anchor="middle" font-size="11" fill="#f4c28a" font-family="monospace">2359</text>
      ${[[697, 301], [856, 305]].map(([x, y]) => `<g transform="translate(${x} ${y})">
        <circle r="16" fill="#653032"/><circle r="12" fill="#ffdf9e"/>
        ${glow(0, 0, 58)}<circle r="9" fill="#fffad3"/>
        <path d="M-55 0L0-2 54 0 0 2Z" fill="#fff9ca" opacity=".7"/>
        <ellipse cy="72" rx="67" ry="12" fill="url(#glow)" opacity=".54"/>
      </g>`).join('')}
    </g>`
  }

  window.MetroTrain = function () {
    return `${railway()}<g class="train">${engine()}</g>
      <path d="M936 248h64v132h-64Z" fill="#1c233b"/>
      <path d="M934 245h66m-58 14h58" stroke="#61435b" stroke-width="6"/>
      <rect x="939" y="204" width="59" height="34" rx="3" fill="#ffc974"/>
      <path d="M940 226h58" stroke="#c43d30" stroke-width="4"/>
      <text x="968" y="221" text-anchor="middle" fill="#4e2226" font-size="12" font-weight="700">夜行</text>
      ${glow(969, 214, 49, 'halo')}`
  }
})()
