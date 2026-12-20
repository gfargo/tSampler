import React from 'react'
import { Box, Text } from '@gfargo/tsoundkit/ink'
import { fitCells } from '@gfargo/tsoundkit/text'
import type { SamplerState } from '../sampler.js'
import { ago, setSummary } from './set-list.js'

/**
The Load list: the saved sets, newest first, with the chosen one marked.
*/
export function OpenScreen({
  state,
  width,
  height,
}: {
  readonly state: SamplerState
  readonly width: number
  readonly height: number
}) {
  const room = Math.max(1, height)
  const first = Math.max(
    0,
    Math.min(state.selected - Math.floor(room / 2), state.sets.length - room)
  )
  const now = new Date()
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text bold>
        Load a saved set
        <Text dimColor>
          {'  '}
          {state.selected + 1} of {state.sets.length}
        </Text>
      </Text>
      {state.sets.slice(first, first + room).map((set, index) => {
        const chosen = first + index === state.selected
        return (
          <Text key={set.folder} inverse={chosen} wrap="truncate">
            {chosen ? '› ' : '  '}
            {fitCells(set.name, Math.max(8, Math.min(28, width - 26)))}
            {setSummary(set)}
            {'  '}
            {ago(set.modified, now)}
          </Text>
        )
      })}
    </Box>
  )
}
