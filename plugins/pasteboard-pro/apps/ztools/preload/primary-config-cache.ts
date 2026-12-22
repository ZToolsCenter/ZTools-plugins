import type { PrivacySettings } from "./privacy";
import type { WindowPreferences } from "./window-preferences";

export type PrimaryConfigCacheStores = Readonly<{
  privacyStore: Readonly<{ get(): Promise<PrivacySettings> }>;
  windowPreferencesStore: Readonly<{ get(): Promise<WindowPreferences> }>;
}>;

// Only readers from the same generation share an in-flight store read.
type ConfigSlot<T> = {
  store: Readonly<{ get(): Promise<T> }>;
  value: T | undefined;
  inFlight: Promise<T> | undefined;
};

const MAX_READ_ATTEMPTS = 3;

/**
 * Primary-window in-memory cache for frequently read plugin configuration.
 * Underlying stores remain uncached so direct store tests always hit DB.
 */
export class PrimaryConfigCache {
  private readonly privacy: ConfigSlot<PrivacySettings>;
  private readonly windowPreferences: ConfigSlot<WindowPreferences>;
  private privacyGeneration = 0;
  private windowPreferencesGeneration = 0;

  constructor(stores: PrimaryConfigCacheStores) {
    this.privacy = { store: stores.privacyStore, value: undefined, inFlight: undefined };
    this.windowPreferences = { store: stores.windowPreferencesStore, value: undefined, inFlight: undefined };
  }

  peek(): Readonly<{
    privacy: PrivacySettings;
    windowPreferences: WindowPreferences;
  }> | undefined {
    if (this.privacy.value === undefined || this.windowPreferences.value === undefined) {
      return undefined;
    }

    return { privacy: this.privacy.value, windowPreferences: this.windowPreferences.value };
  }

  /**
   * Discard superseded results for every waiter, including failures from a replaced read.
   * @example await this.readCurrent(this.privacy, () => this.privacyGeneration);
   */
  private async readCurrent<T>(slot: ConfigSlot<T>, generation: () => number): Promise<T> {
    for (let attempt = 0; attempt < MAX_READ_ATTEMPTS; attempt += 1) {
      if (slot.value !== undefined) {
        return slot.value;
      }

      const before = generation();
      const request = slot.inFlight ?? slot.store.get();

      if (before === generation()) {
        slot.inFlight = request;
      }

      try {
        const value = await request;

        if (before === generation()) {
          slot.value = value;
          return value;
        }
      } catch (error) {
        if (before === generation()) {
          throw error;
        }
      } finally {
        if (slot.inFlight === request && before === generation()) {
          slot.inFlight = undefined;
        }
      }
    }

    if (slot.value !== undefined) {
      return slot.value;
    }

    throw new Error("Primary configuration changed during every read attempt");
  }

  /**
   * Keep the original privacy getter on the same generation-aware path.
   * @example await cache.getPrivacy();
   */
  getPrivacy(): Promise<PrivacySettings> {
    return this.getPrivacySettings();
  }

  /**
   * Read current privacy settings or reject if no stable snapshot is available.
   * @example const settings = await cache.getPrivacySettings();
   */
  getPrivacySettings(): Promise<PrivacySettings> {
    return this.readCurrent(this.privacy, () => this.privacyGeneration);
  }

  /**
   * Read window preferences without returning an invalidated store result.
   * @example const preferences = await cache.getWindowPreferences();
   */
  getWindowPreferences(): Promise<WindowPreferences> {
    return this.readCurrent(this.windowPreferences, () => this.windowPreferencesGeneration);
  }

  setPrivacy(value: PrivacySettings): void {
    this.invalidatePrivacy();
    this.privacy.value = value;
  }

  setWindowPreferences(value: WindowPreferences): void {
    this.invalidateWindowPreferences();
    this.windowPreferences.value = value;
  }

  invalidatePrivacy(): void {
    this.privacyGeneration += 1;
    this.privacy.value = undefined;
    this.privacy.inFlight = undefined;
  }

  invalidateWindowPreferences(): void {
    this.windowPreferencesGeneration += 1;
    this.windowPreferences.value = undefined;
    this.windowPreferences.inFlight = undefined;
  }

  invalidateAll(): void {
    this.invalidatePrivacy();
    this.invalidateWindowPreferences();
  }

  /**
   * Recheck both values together: one may change while the other is still loading.
   * @example const { privacy, windowPreferences } = await cache.warm();
   */
  async warm(): Promise<Readonly<{
    privacy: PrivacySettings;
    windowPreferences: WindowPreferences;
  }>> {
    for (let attempt = 0; attempt < MAX_READ_ATTEMPTS; attempt += 1) {
      await Promise.all([this.getPrivacySettings(), this.getWindowPreferences()]);
      const snapshot = this.peek();

      if (snapshot !== undefined) {
        return snapshot;
      }
    }

    throw new Error("Primary configuration changed while warming the cache");
  }
}
