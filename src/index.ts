#!/usr/bin/env node
/**
 * ФСНБ MCP Server
 *
 * Offline read-only access to ФСНБ-2022 (ГЭСН) normative rates via SQLite + FTS5.
 * Data: official FGISC open data (Минстрой России).
 *
 * Config: FSNB_DATA_DIR (default ~/.fsnb-mcp/data) or FSNB_DB (direct sqlite path)
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { toolDefinitions, toolHandlers } from './handlers.js'

const server = new Server({ name: 'fsnb-mcp', version: '0.1.0' }, { capabilities: { tools: {} } })

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [...toolDefinitions],
}))

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params

  const handler = toolHandlers[name]
  if (!handler) {
    return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true }
  }

  try {
    const result = await handler(args ?? {})
    return { content: [{ type: 'text', text: result }] }
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err)
    return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true }
  }
})

async function main() {
  const transport = new StdioServerTransport()
  await server.connect(transport)
  console.error('ФСНБ MCP Server running on stdio')
}

main().catch(console.error)
