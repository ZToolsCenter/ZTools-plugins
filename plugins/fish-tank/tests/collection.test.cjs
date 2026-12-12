const test = require('node:test')
const assert = require('node:assert/strict')
const tank = require('../src/collection.js')

const valid = 'FISH1|红鳍鲤|dd5c40|ffe59a|34'
const pixels = fn => {
  const data = new Uint8ClampedArray(32 * 32 * 4)
  for (let i = 0; i < 1024; i++) data.set(fn(i % 32, Math.floor(i / 32)), i * 4)
  return data
}
test('fresh collections are independent and JSON round-trip without changing genes', () => {
  const a = tank.fresh()
  assert.equal(a.fish.length, 6)
  tank.append(a,tank.fromCode(valid))
  assert.equal(tank.fresh().fish.length, 6)
  assert.equal(tank.feed(a,6),true)
  assert.equal(tank.feed(a,-1),false)
  assert.equal(a.fish[6].meals, 1)
  a.paused = true
  assert.deepEqual(tank.restore(JSON.parse(JSON.stringify(a))), a)
})

test('fish codes retain species, colours and length, including uppercase hex', () => {
  const f = tank.fromCode('  '+valid.replace('dd5c40','DD5C40')+'\n')
  assert.deepEqual([f.name,f.a,f.b,f.cm,f.origin],['红鳍鲤','dd5c40','ffe59a',34,'鱼码'])
})
test('invalid codes and unsafe display names do not create a fish', () => {
  for (const v of ['', null, 4, valid+'|x', 'FISH2|红鳍鲤|dd5c40|ffe59a|34',
    valid.replace('红鳍鲤','<img>'),valid.replace('dd5c40','dd5c4!'),valid.replace('红鳍鲤',''),
    ...['0','04','10000','-1','0.4','1e2',''].map(n=>valid.replace('34',n))
  ]) assert.equal(tank.fromCode(v), null)
})

test('two-colour photo uses both clusters and preserves spatial variation without path data', () => {
  const red = [255,0,0,255], blue = [0,0,255,255]
  const horizontal = pixels(x => x < 16 ? red : blue)
  const vertical = pixels((x,y) => y < 16 ? red : blue)
  const a = tank.fromPixels(horizontal), b = tank.fromPixels(vertical)
  assert.deepEqual(tank.fromPixels(horizontal),a)
  assert.deepEqual([a.a,a.b],['ff0000','0000ff'])
  assert.notEqual(a.texture,b.texture)
  assert.equal(a.texture.length,64)
  assert.equal(a.origin,'照片')
  assert.equal(tank.append(tank.fresh(),a),true)
  assert.ok(JSON.stringify(a).length < 320)
})
test('transparent pixels are excluded, opaque monochrome remains valid', () => {
  assert.equal(tank.fromPixels(pixels(()=>[42,42,42,0])),null)
  assert.equal(tank.fromPixels([1,2,3,4]),null)
  const a = tank.fromPixels(pixels(x=>x>12 ? [255,255,255,0] : [0,0,0,255]))
  assert.deepEqual([a.a,a.b],['000000','000000'])
})
test('offspring inherits both parents and generation number and cannot self-pair', () => {
  const state = tank.fresh()
  const [a,b] = state.fish
  assert.equal(tank.breed(a,a,0),null)
  const f = tank.breed(a,b,0)
  assert.ok([a.a,a.b].includes(f.a))
  assert.ok([b.a,b.b].includes(f.b))
  assert.ok([a.type,b.type].includes(f.type))
  assert.equal(f.generation,2)
  assert.equal(tank.append(state,f),true)
  assert.equal(state.births,1)
  assert.equal(tank.breed(f,a,1).generation,3)
})
test('full tank refuses additions without mutating it', () => {
  const state = tank.fresh()
  while (state.fish.length < tank.limit) assert.ok(tank.append(state,tank.fromCode(valid)))
  assert.equal(tank.append(state,tank.fromCode(valid)),false)
  assert.equal(state.fish.length,tank.limit)
})
test('corrupt saves recover healthy fish and safe defaults', () => {
  const f = tank.fromCode(valid)
  const state = tank.restore({ paused: 1, meals: -1, fish: [f,null,{...f,name:'<fish>'},{...f,type:4},
    {...f,texture:'q'.repeat(64)},{...f,seed:Infinity},{...f,cm:0}] })
  assert.deepEqual(state.fish,[f])
  assert.equal(state.paused,false)
  assert.equal(state.meals,0)
  for (const corrupt of [null,{},[],{fish:[0]},{fish:'abc'}]) {
    assert.deepEqual(tank.restore(corrupt),tank.fresh())
  }
})
