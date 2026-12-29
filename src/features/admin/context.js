import { createContext, useContext, useSyncExternalStore } from "react";

export const AdminContext = createContext(null);
export const useAdmin = () => useContext(AdminContext);
const empty = Object.freeze([]);
const subscribeIdle = () => () => {};
const getIdle = () => empty;
export function useAdminJournal() {
  const handle = useAdmin();
  return useSyncExternalStore(
    handle?.subscribe ?? subscribeIdle,
    handle?.getSnapshot ?? getIdle,
  );
}
