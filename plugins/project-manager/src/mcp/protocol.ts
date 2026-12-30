import { tools } from './toolSchemas.json';
import { version } from '../../package.json';

export type Permissions = { read: boolean; write: boolean };
type Fields = Record<string, unknown>;
type Tool = (args: unknown) => Promise<unknown>;
const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];

function object(value: unknown): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mixed(name: string) {
  return name === 'project_group' || name === 'project_command';
}

function allowed(name: string, args: Fields, permissions: Permissions): boolean {
  if (name === 'project_list' || name === 'project_get') return permissions.read;
  if (mixed(name) && args.action === 'list') return permissions.read;
  if (!permissions.write) return false;
  if (name === 'project_batch' && Array.isArray(args.operations)) {
    // Reject unauthorized steps before the first write, even if nested in a mixed tool.
    return args.operations.every(item => object(item) && typeof item.tool === 'string'
      && item.tool !== 'project_batch' && object(item.arguments)
      && allowed(item.tool, item.arguments, permissions));
  }
  return true;
}

function discover({ read, write }: Permissions) {
  return Object.entries(tools).flatMap(([name, spec]) => {
    if (name === 'project_group' || name === 'project_command') {
      if (!read && !write) return [];
      const schema = structuredClone(tools[name]);
      const action = schema.inputSchema.properties.action;
      action.enum = action.enum.filter(a => a === 'list' ? read : write);
      if (!write) schema.description = name === 'project_group' ? '列出项目分组。' : '按项目 ID 列出命令配置。';
      return [{ name, ...schema }];
    }
    return allowed(name, {}, { read, write }) ? [{ name, ...spec }] : [];
  });
}

// A successful edit normally returns the whole project summary or command list.
function receipt(value: unknown): Fields {
  if (!object(value)) return {};
  const result: Fields = {};
  for (const key of ['ok', 'id', 'commandId', 'removedId', 'failedIndex', 'error']) {
    if (key in value) result[key] = value[key];
  }
  if (Array.isArray(value.results)) result.results = value.results.map(receipt);
  return result;
}

export async function handleMcp(body: string, permissions: Permissions, handlers: ReadonlyMap<string, Tool>) {
  let id: unknown = null;
  const error = (code: number, message: string, status = 200) => ({
    status, body: { jsonrpc: '2.0', id, error: { code, message } },
  });
  const success = (result: Fields) => ({ status: 200, body: { jsonrpc: '2.0', id, result } });
  let request: unknown;
  try {
    request = JSON.parse(body);
  } catch {
    return error(-32700, 'Parse error', 400);
  }
  if (!object(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    return error(-32600, 'Invalid request', 400);
  }
  if (!('id' in request)) return { status: 202 };
  if (typeof request.id !== 'string' && !Number.isSafeInteger(request.id)) return error(-32600, 'Invalid ID', 400);
  id = request.id;
  const params = request.params === undefined ? {} : request.params;
  if (!object(params)) return error(-32602, 'Invalid params');
  switch (request.method) {
    case 'initialize': {
      const protocolVersion = params.protocolVersion;
      if (typeof protocolVersion !== 'string') return error(-32602, 'Missing protocolVersion');
      return success({
        protocolVersion: versions.includes(protocolVersion) ? protocolVersion : versions[0],
        capabilities: { tools: {} }, serverInfo: { name: 'project-manager', version },
      });
    }
    case 'ping': return success({});
    case 'tools/list': return success({ tools: discover(permissions) });
    case 'tools/call': {
      const name = params.name;
      const args = params.arguments === undefined ? {} : params.arguments;
      if (typeof name !== 'string' || !object(args)) return error(-32602, 'Invalid tool or arguments');
      const handler = handlers.get(name);
      if (!handler || !Object.prototype.hasOwnProperty.call(tools, name)) return error(-32602, 'Unknown tool');
      if (!allowed(name, args, permissions)) return error(-32602, 'Operation not permitted');
      const result = await handler(args);
      if (!object(result)) return error(-32603, 'Invalid tool response');
      const data = permissions.read ? result : receipt(result);
      return success({ content: [{ type: 'text', text: JSON.stringify(data) }], isError: !result.ok });
    }
    default: return error(-32601, 'Method not found');
  }
}
