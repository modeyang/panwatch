import type { WatchGroup } from "./domain.ts";

export interface GroupStore {
  listGroups(): WatchGroup[];
  createGroup(name: string, id?: string): WatchGroup;
  deleteGroup(id: string): boolean;
}
