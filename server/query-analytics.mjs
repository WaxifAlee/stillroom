import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createReview } from './analytics-review.mjs'
import { queryAnalytics, stillroomDataDirectory } from './analytics.mjs'

const database = join(stillroomDataDirectory(), 'analytics.sqlite')
if (!existsSync(database)) {
  console.log(JSON.stringify({ schema: 1, counters: [], findings: [] }))
} else {
  console.log(JSON.stringify(createReview(queryAnalytics(database)), null, 2))
}
