const choices = [...document.querySelectorAll('.picker button')]
const captions = document.querySelectorAll('#captions article')
const image = document.querySelector('#scene')
const label = document.querySelector('#figure-label')
const pad = value => String(value).padStart(2, '0')

function show(index) {
  const current = choices[index]
  const scene = current.dataset
  choices.forEach((choice, i) => {
    choice.setAttribute('aria-pressed', String(i === index))
    captions[i].hidden = i !== index
  })
  image.alt = scene.alt
  image.src = scene.src
  document.querySelector('#original').href = scene.src
  document.querySelector('#full').href = scene.src
  label.textContent = '图 ' + pad(index + 1) + ' / ' + pad(choices.length) + '　' + scene.label
}

choices.forEach((choice, index) => {
  choice.addEventListener('click', () => show(index))
  choice.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const delta = event.key === 'ArrowLeft' ? -1 : 1
    const next = (index + delta + choices.length) % choices.length
    choices[next].focus()
    show(next)
  })
})
