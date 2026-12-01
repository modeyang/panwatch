import type { WatchGroup } from "./domain.ts";

export interface GroupStore {
  listGroups(): WatchGroup[];
  createGroup(name: string, id?: string): WatchGroup;
  renameGroup(id: string, name: string): boolean;
  deleteGroup(id: string): boolean;
}
