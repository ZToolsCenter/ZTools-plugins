import {
  compareStableOrder,
  PinboardSchema,
  type HybridClock,
  type Pinboard,
} from "@pasteboard-pro/core";
import { mergePinboard, type Tombstone } from "@pasteboard-pro/sync-protocol";
import { runDatabaseCommit } from "./clipboard-write-coordinator";
import {
  documentRevision,
  getOptionalDocument,
  isDatabaseStatus,
} from "./clipboard-document-database";
import {
  documentsFromAllDocs,
  type ZToolsDocumentDatabase,
} from "./clipboard-store";
import { nextFieldClock, nextUpdatedAt } from "./field-clock-advance";
import {
  applyPinboardOrderKey,
  normalizedPinboardColor,
  normalizedPinboardName,
  planPinboardCreate,
  planPinboardMove,
  type PinboardRebalanceUpdate,
} from "./pinboard-order-plan";
import {
  assertPinboardWriteAck,
  deletePinboardDocumentWithTombstone,
  normalizedPinboardRev,
  pinboardAckRevision,
  pinboardConflictError,
} from "./pinboard-tombstone";

export type PinboardStoreOptions = Readonly<{
  deviceId: string;
  now?: () => number;
  idFactory?: () => string;
}>;

type AppliedRebalance = Readonly<{
  previous: Pinboard;
  writtenRev: string | undefined;
}>;

class PinboardOrderPlanConflictError extends Error {
  constructor() {
    super("Pinboard ordering changed concurrently during rebalance");
    this.name = "PinboardOrderPlanConflictError";
  }
}

const PINBOARD_PREFIX = "pasteboard-pro:pinboard:";
const MAX_CONFLICT_RETRIES = 4;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function pinboardFromDocument(value: unknown): Pinboard | undefined {
  if (!isRecord(value) || value.type !== "pasteboard-pro-pinboard") {
    return undefined;
  }
  const parsed = PinboardSchema.safeParse(value.pinboard);
  return parsed.success ? parsed.data : undefined;
}

export class ZToolsPinboardStore {
  private readonly database: ZToolsDocumentDatabase;
  private readonly deviceId: string;
  private readonly now: () => number;
  private readonly idFactory: () => string;

  constructor(database: ZToolsDocumentDatabase, options: PinboardStoreOptions) {
    this.database = database;
    this.deviceId = options.deviceId.trim();
    if (this.deviceId.length === 0) {
      throw new TypeError("Pinboard store requires a device id");
    }
    this.now = options.now ?? Date.now;
    this.idFactory = options.idFactory ?? (() => crypto.randomUUID());
  }

  async list(): Promise<Pinboard[]> {
    if (this.database.allDocs === undefined) {
      throw new TypeError("ZTools database does not expose allDocs");
    }
    const result = await this.database.allDocs({
      include_docs: true,
      startkey: PINBOARD_PREFIX,
      endkey: `${PINBOARD_PREFIX}\uffff`,
    });
    return documentsFromAllDocs(
      result,
      "ZTools database returned invalid Pinboard rows",
    )
      .flatMap((document) => {
        const pinboard = pinboardFromDocument(document);
        return pinboard === undefined ? [] : [pinboard];
      })
      .sort((left, right) => compareStableOrder(left, right));
  }

  async create(name: string, color: string): Promise<Pinboard> {
    const validName = normalizedPinboardName(name);
    const validColor = normalizedPinboardColor(color);
    return await runDatabaseCommit(this.database, async () => {
      for (let planAttempt = 0; planAttempt < MAX_CONFLICT_RETRIES; planAttempt += 1) {
        const boards = await this.list();
        const timestamp = this.timestamp();
        const plan = planPinboardCreate(boards, timestamp, this.deviceId);
        const clock = (counter: number): HybridClock => ({
          wallMs: timestamp,
          counter,
          deviceId: this.deviceId,
        });
        const pinboard = PinboardSchema.parse({
          id: this.idFactory(),
          name: validName,
          color: validColor,
          orderKey: plan.orderKey,
          createdAt: new Date(timestamp).toISOString(),
          updatedAt: new Date(timestamp).toISOString(),
          fieldClocks: {
            name: clock(0),
            color: clock(1),
            orderKey: clock(2),
          },
        });
        try {
          await this.commitRebalanceAndTarget(plan.rebalanceUpdates, timestamp, async () => {
            await this.putNew(pinboard);
            return pinboard;
          });
          return pinboard;
        } catch (error) {
          if (
            error instanceof PinboardOrderPlanConflictError &&
            planAttempt < MAX_CONFLICT_RETRIES - 1
          ) {
            continue;
          }
          throw error;
        }
      }
      throw new PinboardOrderPlanConflictError();
    });
  }

  async rename(id: string, name: string): Promise<Pinboard> {
    const validName = normalizedPinboardName(name);
    return await runDatabaseCommit(this.database, () =>
      this.updateFieldWithRetry(id, (pinboard) => {
        const timestamp = this.timestamp();
        const nameClock = nextFieldClock(pinboard.fieldClocks.name, timestamp, this.deviceId);
        return PinboardSchema.parse({
          ...pinboard,
          name: validName,
          updatedAt: nextUpdatedAt(pinboard.updatedAt, timestamp, nameClock.wallMs),
          fieldClocks: { ...pinboard.fieldClocks, name: nameClock },
        });
      }),
    );
  }

  async updateColor(id: string, color: string): Promise<Pinboard> {
    const validColor = normalizedPinboardColor(color);
    return await runDatabaseCommit(this.database, () =>
      this.updateFieldWithRetry(id, (pinboard) => {
        const timestamp = this.timestamp();
        const colorClock = nextFieldClock(pinboard.fieldClocks.color, timestamp, this.deviceId);
        return PinboardSchema.parse({
          ...pinboard,
          color: validColor,
          updatedAt: nextUpdatedAt(pinboard.updatedAt, timestamp, colorClock.wallMs),
          fieldClocks: { ...pinboard.fieldClocks, color: colorClock },
        });
      }),
    );
  }

  async moveBetween(
    id: string,
    beforeId?: string,
    afterId?: string,
  ): Promise<Pinboard> {
    return await runDatabaseCommit(this.database, async () => {
      for (let planAttempt = 0; planAttempt < MAX_CONFLICT_RETRIES; planAttempt += 1) {
        const boards = await this.list();
        const timestamp = this.timestamp();
        const plan = planPinboardMove(
          boards,
          id,
          beforeId,
          afterId,
          timestamp,
          this.deviceId,
        );
        try {
          return await this.commitRebalanceAndTarget(
            plan.rebalanceUpdates,
            timestamp,
            async () => {
              const written = await this.putOrderKeyConditional(
                plan.moving,
                plan.nextOrderKey,
                timestamp,
                true,
              );
              return written.written;
            },
          );
        } catch (error) {
          if (
            error instanceof PinboardOrderPlanConflictError &&
            planAttempt < MAX_CONFLICT_RETRIES - 1
          ) {
            continue;
          }
          throw error;
        }
      }
      throw new PinboardOrderPlanConflictError();
    });
  }

  async putSynced(
    pinboard: Pinboard,
    expected?: Readonly<{ rev?: string; existed?: boolean }>,
  ): Promise<Readonly<{ pinboard: Pinboard; rev?: string }>> {
    return await runDatabaseCommit(this.database, () =>
      this.put(PinboardSchema.parse(pinboard), true, expected),
    );
  }

  async removeSynced(
    id: string,
    expected?: string | Readonly<{ documentId?: string; rev?: string; existed?: boolean }>,
  ): Promise<void> {
    const remove = this.database.remove;
    if (remove === undefined) {
      throw new TypeError("ZTools database does not expose remove");
    }
    const strictCas = expected !== undefined;
    const expectedRev = normalizedPinboardRev(
      typeof expected === "string" ? expected : expected?.rev,
    );
    const expectedDocId = typeof expected === "string" ? undefined : expected?.documentId;
    await runDatabaseCommit(this.database, async () => {
      const docId = this.documentId(id);
      if (expectedDocId !== undefined && expectedDocId !== docId) {
        throw pinboardConflictError();
      }
      if (strictCas && expectedRev === undefined) {
        throw pinboardConflictError();
      }
      const existing = await getOptionalDocument(this.database, docId);
      if (existing === undefined) return;
      const currentRev = documentRevision(existing);
      if (strictCas && currentRev !== expectedRev) {
        throw pinboardConflictError();
      }
      try {
        assertPinboardWriteAck(
          await remove(strictCas ? { _id: docId, _rev: expectedRev } : existing),
        );
      } catch (error) {
        if (isDatabaseStatus(error, 404)) return;
        throw error;
      }
    });
  }

  async delete(id: string): Promise<Tombstone> {
    return await runDatabaseCommit(this.database, async () => {
      const pinboard = await this.required(id);
      return await deletePinboardDocumentWithTombstone({
        database: this.database,
        pinboard,
        documentId: this.documentId(id),
        deviceId: this.deviceId,
        timestamp: this.timestamp(),
      });
    });
  }

  private async commitRebalanceAndTarget<T>(
    updates: readonly PinboardRebalanceUpdate[],
    timestamp: number,
    commitTarget: () => Promise<T>,
  ): Promise<T> {
    const applied: AppliedRebalance[] = [];
    try {
      for (const { previous, next } of updates) {
        const written = await this.putOrderKeyConditional(
          previous,
          next.orderKey,
          timestamp,
          false,
        );
        applied.push({ previous: written.previous, writtenRev: written.writtenRev });
      }
      return await commitTarget();
    } catch (error) {
      const rollbackErrors: unknown[] = [];
      for (let index = applied.length - 1; index >= 0; index -= 1) {
        const entry = applied[index]!;
        try {
          await this.rollbackPinboard(entry.previous, entry.writtenRev);
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }
      if (rollbackErrors.length > 0) {
        throw new AggregateError(
          [error, ...rollbackErrors],
          "Pinboard update and rebalance rollback both failed",
        );
      }
      throw error;
    }
  }

  private async writeDocument(
    id: string,
    pinboard: Pinboard,
    rev?: string,
  ): Promise<string | undefined> {
    const ack = await this.database.put({
      _id: id,
      ...(rev === undefined ? {} : { _rev: rev }),
      type: "pasteboard-pro-pinboard",
      pinboard: structuredClone(pinboard),
    });
    assertPinboardWriteAck(ack);
    return pinboardAckRevision(ack);
  }

  private async putOrderKeyConditional(
    expectedSnapshot: Pinboard,
    nextOrderKey: string,
    timestamp: number,
    missingThrowsRangeError: boolean,
  ): Promise<Readonly<{ previous: Pinboard; written: Pinboard; writtenRev: string | undefined }>> {
    const docId = this.documentId(expectedSnapshot.id);
    for (let attempt = 0; attempt < MAX_CONFLICT_RETRIES; attempt += 1) {
      const current = await getOptionalDocument(this.database, docId);
      if (current === undefined) {
        if (missingThrowsRangeError) {
          throw new RangeError("Pinboard does not exist");
        }
        throw new PinboardOrderPlanConflictError();
      }
      const existing = pinboardFromDocument(current);
      if (existing === undefined) {
        throw new TypeError("Stored Pinboard document is invalid");
      }
      if (existing.orderKey !== expectedSnapshot.orderKey) {
        throw new PinboardOrderPlanConflictError();
      }
      const updated = applyPinboardOrderKey(existing, nextOrderKey, timestamp, this.deviceId);
      try {
        const writtenRev = await this.writeDocument(docId, updated, documentRevision(current));
        return { previous: existing, written: updated, writtenRev };
      } catch (error) {
        if (!isDatabaseStatus(error, 409) || attempt === MAX_CONFLICT_RETRIES - 1) {
          throw error;
        }
      }
    }
    throw new PinboardOrderPlanConflictError();
  }

  private async putNew(pinboard: Pinboard): Promise<string | undefined> {
    return await this.writeDocument(this.documentId(pinboard.id), pinboard);
  }

  private async updateFieldWithRetry(
    id: string,
    buildNext: (current: Pinboard) => Pinboard,
  ): Promise<Pinboard> {
    const docId = this.documentId(id);
    for (let attempt = 0; attempt < MAX_CONFLICT_RETRIES; attempt += 1) {
      const current = await getOptionalDocument(this.database, docId);
      if (current === undefined) {
        throw new RangeError("Pinboard does not exist");
      }
      const existing = pinboardFromDocument(current);
      if (existing === undefined) {
        throw new TypeError("Stored Pinboard document is invalid");
      }
      const updated = buildNext(existing);
      try {
        await this.writeDocument(docId, updated, documentRevision(current));
        return updated;
      } catch (error) {
        if (!isDatabaseStatus(error, 409) || attempt === MAX_CONFLICT_RETRIES - 1) {
          throw error;
        }
      }
    }
    throw pinboardConflictError();
  }

  private async rollbackPinboard(
    previous: Pinboard,
    writtenRev: string | undefined,
  ): Promise<void> {
    if (writtenRev === undefined) return;
    const id = this.documentId(previous.id);
    const current = await getOptionalDocument(this.database, id);
    if (current === undefined || documentRevision(current) !== writtenRev) {
      return;
    }
    try {
      await this.writeDocument(id, previous, writtenRev);
    } catch (error) {
      if (isDatabaseStatus(error, 409) || isDatabaseStatus(error, 404)) {
        return;
      }
      throw error;
    }
  }

  private timestamp(): number {
    const value = this.now();
    if (!Number.isSafeInteger(value) || !Number.isFinite(new Date(value).getTime())) {
      throw new RangeError("Pinboard clock must return a valid millisecond timestamp");
    }
    return value;
  }

  private documentId(id: string): string {
    return `${PINBOARD_PREFIX}${id}`;
  }

  private async required(id: string): Promise<Pinboard> {
    const document = await getOptionalDocument(this.database, this.documentId(id));
    if (document === undefined) {
      throw new RangeError("Pinboard does not exist");
    }
    const pinboard = pinboardFromDocument(document);
    if (pinboard === undefined) {
      throw new TypeError("Stored Pinboard document is invalid");
    }
    return pinboard;
  }

  private async put(
    pinboard: Pinboard,
    mergeOnConflict = false,
    expected?: Readonly<{ rev?: string; existed?: boolean }>,
  ): Promise<Readonly<{ pinboard: Pinboard; rev?: string }>> {
    const id = this.documentId(pinboard.id);
    if (expected !== undefined) {
      const expectedRev = normalizedPinboardRev(expected.rev);
      if (expected.existed !== false && expectedRev === undefined) {
        throw pinboardConflictError();
      }
      const rev = await this.writeDocument(
        id,
        pinboard,
        expected.existed === false ? undefined : expectedRev,
      );
      return { pinboard, ...(rev === undefined ? {} : { rev }) };
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const current = await getOptionalDocument(this.database, id);
      const existing = attempt > 0 && mergeOnConflict ? pinboardFromDocument(current) : undefined;
      const toWrite = existing === undefined ? pinboard : mergePinboard(existing, pinboard);
      try {
        const rev = await this.writeDocument(id, toWrite, documentRevision(current));
        return { pinboard: toWrite, ...(rev === undefined ? {} : { rev }) };
      } catch (error) {
        if (!isDatabaseStatus(error, 409) || attempt === 2) throw error;
      }
    }
    throw pinboardConflictError();
  }
}
