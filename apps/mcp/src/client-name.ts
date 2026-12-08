/**
 * `x-client` of every request the MCP sends to Penpot: the engine client
 * and every raw fetch (comments, assets, render RPCs, token probes, team
 * fonts). Instances with `client-header-check` refuse RPC calls without it
 * (403), and Penpot's audit log attributes the calls by it.
 */
export const CLIENT_NAME = 'penpot-tools-mcp/0.2.0';
