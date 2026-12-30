import { Channel, invoke } from '@tauri-apps/api/core';
import { shallowRef } from 'vue';
import { createProjectTools } from './projectTools';
import { handleMcp, type Permissions } from './protocol';

export type McpOptions = Permissions & { enabled: boolean; port: number };
type Status = { options: McpOptions; running: boolean };
type Message = Permissions & { sequence: number; body: string };
export const mcpStatus = shallowRef<Status>();
export const mcpError = shallowRef('');
let closing = false;
let pending: Promise<void> = Promise.resolve();

export async function refreshMcp() {
  try {
    mcpStatus.value = await invoke<Status>('mcp_status');
    mcpError.value = mcpStatus.value.options.enabled && !mcpStatus.value.running ? 'bind' : '';
  } catch {
    mcpError.value = 'config';
  }
}

export async function applyMcp(options: McpOptions, rotate = false) {
  try {
    mcpStatus.value = await invoke<Status>('mcp_apply', { options, rotate });
    mcpError.value = '';
    return true;
  } catch (e) {
    mcpError.value = e === 'bind' || e === 'random' || e === 'port' ? e : 'config';
    return false;
  }
}

export async function resetMcpConfig() {
  try {
    mcpStatus.value = await invoke<Status>('mcp_reset');
    mcpError.value = '';
    return true;
  } catch (e) {
    mcpError.value = e === 'random' ? e : 'config';
    return false;
  }
}

export async function attachMcp() {
  const tools = createProjectTools(Promise.resolve());
  const channel = new Channel<Message>();
  channel.onmessage = message => {
    const { sequence, body } = message;
    const respond = (reply: unknown) => invoke<void>('mcp_respond', { sequence, reply });
    pending = pending.then(async () => {
      if (closing) return respond({ status: 503 });
      const reply = await handleMcp(body, message, tools).catch(() => ({ status: 500 }));
      await respond(reply);
    }).catch(() => { mcpError.value = 'bridge'; });
  };
  try {
    mcpStatus.value = await invoke<Status>('mcp_attach', { channel });
  } catch {
    await refreshMcp();
  }
}

export function pauseMcp() {
  closing = true;
  return pending;
}

export function resumeMcp() {
  closing = false;
}
