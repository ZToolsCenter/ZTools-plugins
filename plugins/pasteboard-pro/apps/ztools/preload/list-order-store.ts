import type { ZToolsDocumentDatabase } from "./clipboard-store";

export type ListOrders = Readonly<Record<string, readonly string[]>>;

const LIST_ORDER_ID = "pasteboard-pro:settings:list-orders";
const PINBOARD_SCOPE_PREFIX = "pinboard:";
const MAX_ORDERED_ITEMS = 100_000;
const MAX_SCOPES = 258;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isDatabaseStatus(error: unknown, status: number): boolean {
  return (
    isRecord(error) &&
    (error.status === status || error.statusCode === status)
  );
}

function normalizedScope(value: string): string {
  const scope = value.trim();
  if (
    scope === "all" ||
    scope === "smart:text" ||
    scope === "smart:image" ||
    (scope.startsWith(PINBOARD_SCOPE_PREFIX) &&
      scope.length > PINBOARD_SCOPE_PREFIX.length &&
      scope.length <= 1_024)
  ) {
    return scope;
  }
  throw new TypeError("List order scope must be all, a smart group, or a custom pinboard");
}

function normalizedItemIds(values: readonly string[]): string[] {
  if (values.length > MAX_ORDERED_ITEMS) {
    throw new RangeError(`List order is limited to ${MAX_ORDERED_ITEMS} items`);
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const value of values) {
    if (typeof value !== "string" || value.length === 0 || value.length > 1_024) {
      throw new TypeError("List order item ids must be non-empty strings");
    }
    if (!seen.has(value)) {
      seen.add(value);
      ids.push(value);
    }
  }
  return ids;
}

function parsedOrdersFromDocument(value: unknown): Map<string, string[]> {
  if (!isRecord(value) || !isRecord(value.orders)) return new Map();
  const valid = new Map<string, string[]>();
  for (const [scope, ids] of Object.entries(value.orders)) {
    if (!Array.isArray(ids)) continue;
    try {
      valid.set(normalizedScope(scope), normalizedItemIds(ids as string[]));
    } catch {
      // Ignore malformed legacy or externally edited entries without losing valid scopes.
    }
  }
  return valid;
}

function boundedOrders(valid: ReadonlyMap<string, string[]>): Record<string, string[]> {
  if (valid.size <= MAX_SCOPES) {
    return Object.fromEntries(valid);
  }
  const bounded = new Map<string, string[]>();
  const allOrder = valid.get("all");
  if (allOrder !== undefined) {
    bounded.set("all", allOrder);
  }
  for (const [scope, ids] of valid) {
    if (bounded.size >= MAX_SCOPES) break;
    bounded.set(scope, ids);
  }
  return Object.fromEntries(bounded);
}

function ordersFromDocument(value: unknown): Record<string, string[]> {
  return boundedOrders(parsedOrdersFromDocument(value));
}

function documentRevision(value: unknown): string | undefined {
  return isRecord(value) && typeof value._rev === "string"
    ? value._rev
    : undefined;
}

export class ZToolsListOrderStore {
  constructor(private readonly database: ZToolsDocumentDatabase) {}

  private async readOptionalDocument(): Promise<unknown | undefined> {
    try {
      return await this.database.get(LIST_ORDER_ID);
    } catch (error) {
      if (isDatabaseStatus(error, 404)) return undefined;
      throw error;
    }
  }

  private async persistOrders(
    revision: string | undefined,
    orders: Record<string, string[]>,
  ): Promise<void> {
    await this.database.put({
      _id: LIST_ORDER_ID,
      ...(revision === undefined ? {} : { _rev: revision }),
      type: "pasteboard-pro-list-orders",
      orders,
    });
  }

  async get(): Promise<Record<string, string[]>> {
    const current = await this.readOptionalDocument();
    return current === undefined ? {} : ordersFromDocument(current);
  }

  async promoteAllScope(itemId: string): Promise<Record<string, string[]> | undefined> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await this.readOptionalDocument();
      if (current === undefined) return undefined;
      const revision = documentRevision(current);
      const orders = ordersFromDocument(current);
      const currentAll = orders.all;
      if (currentAll === undefined || currentAll.length === 0 || currentAll[0] === itemId) {
        return undefined;
      }
      const index = currentAll.indexOf(itemId);
      if (index === -1) return undefined;
      orders.all = [itemId, ...currentAll.slice(0, index), ...currentAll.slice(index + 1)];
      try {
        await this.persistOrders(revision, orders);
        return structuredClone(orders);
      } catch (error) {
        if (!isDatabaseStatus(error, 409) || attempt === 2) throw error;
      }
    }
    return undefined;
  }

  async put(scopeInput: string, itemIdsInput: readonly string[]): Promise<Record<string, string[]>> {
    const scope = normalizedScope(scopeInput);
    const itemIds = normalizedItemIds(itemIdsInput);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await this.readOptionalDocument();
      const revision = documentRevision(current);
      const orders = ordersFromDocument(current);
      if (!(scope in orders) && Object.keys(orders).length >= MAX_SCOPES) {
        throw new RangeError(`List order is limited to ${MAX_SCOPES} scopes`);
      }
      orders[scope] = itemIds;
      try {
        await this.persistOrders(revision, orders);
        return structuredClone(orders);
      } catch (error) {
        if (!isDatabaseStatus(error, 409) || attempt === 2) throw error;
      }
    }
    return {};
  }

  /** Remove a non-`all` scope from persisted list orders, keeping `all` intact.
   * @example await store.removeScope("pinboard:board-1")
   */
  async removeScope(scopeInput: string): Promise<Record<string, string[]>> {
    const scope = normalizedScope(scopeInput);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await this.readOptionalDocument();
      if (current === undefined) return {};
      const revision = documentRevision(current);
      const orders = ordersFromDocument(current);
      if (scope === "all" || !(scope in orders)) {
        return structuredClone(orders);
      }
      delete orders[scope];
      try {
        await this.persistOrders(revision, orders);
        return structuredClone(orders);
      } catch (error) {
        if (!isDatabaseStatus(error, 409) || attempt === 2) throw error;
      }
    }
    return {};
  }

  /** Prune stale `pinboard:*` scopes absent from `validPinboardIds` while preserving `all` and smart scopes.
   * @example await store.pruneScopes(new Set(["board-1"]))
   */
  async pruneScopes(validPinboardIds: ReadonlySet<string>): Promise<Record<string, string[]>> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await this.readOptionalDocument();
      if (current === undefined) return {};
      const revision = documentRevision(current);
      const parsed = parsedOrdersFromDocument(current);
      let removed = false;
      for (const scope of [...parsed.keys()]) {
        if (!scope.startsWith(PINBOARD_SCOPE_PREFIX)) continue;
        const pinboardId = scope.slice(PINBOARD_SCOPE_PREFIX.length);
        if (!validPinboardIds.has(pinboardId)) {
          parsed.delete(scope);
          removed = true;
        }
      }
      const orders = boundedOrders(parsed);
      if (!removed) {
        return structuredClone(orders);
      }
      try {
        await this.persistOrders(revision, orders);
        return structuredClone(orders);
      } catch (error) {
        if (!isDatabaseStatus(error, 409) || attempt === 2) throw error;
      }
    }
    return {};
  }
}
