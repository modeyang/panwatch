export const DEFAULT_GROUP_ID = "default";
export const DEFAULT_GROUP_NAME = "默认分组";

export interface WatchGroup {
  id: string;
  name: string;
  orderedStockIds: readonly string[];
  isDefault: boolean;
}

export type GroupError = "invalid-name" | "group-limit" | "not-found" | "default-group";
export type Result<T, E> = { ok: true; value: T } | { ok: false; error: E };
