const { createRanking } = require('../preload/ranking.cjs')
const { boards } = require('../preload/sources.cjs')
const load = createRanking()
for (const {id} of boards) {
  load(id).then(({items}) => console.log(id, items.length, '条')).catch(error => {
    console.error(id, error.message)
    process.exitCode = 1
  })
}
