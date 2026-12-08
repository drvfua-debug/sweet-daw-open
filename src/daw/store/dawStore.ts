"use client";

import { useStore } from "zustand";
import { dawStore } from "./dawStoreCore";

export type { ActiveView, AiTrackSnapshot, AiMasterSnapshot, AiMixSnapshot, MixDoctorAudition } from "./dawStoreCore";

type DawStoreState = ReturnType<typeof dawStore.getState>;

function useBoundDawStore(): DawStoreState;
function useBoundDawStore<T>(selector: (state: DawStoreState) => T): T;
function useBoundDawStore(selector = (state: DawStoreState): unknown => state) {
  return useStore(dawStore, selector);
}

export const useDawStore = Object.assign(useBoundDawStore, dawStore);
