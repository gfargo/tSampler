#!/usr/bin/env node
import process from 'node:process'
import { launchProblem } from '@gfargo/tsoundkit/launch'
import { LAUNCH } from './flags.js'

// React runs in production mode unless asked otherwise. Tests import the app
// directly and keep development mode.
process.env['NODE_ENV'] ??= 'production'

const problem = launchProblem({
  ...LAUNCH,
  words: process.argv.slice(2),
  stdinIsTerminal: process.stdin.isTTY === true,
  stdoutIsTerminal: process.stdout.isTTY === true,
})
if (problem === undefined) {
  await import('./cli.js')
} else {
  console.error(problem)
  process.exitCode = 1
}
