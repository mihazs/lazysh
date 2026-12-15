import {useRef, useState} from "react";

/** An index or drop position belongs to the visible list until its mutation commits. */
export function useSerializedPreferenceSave() {
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  function save(write: () => boolean | Promise<boolean>) {
    if (pending.current) return false;
    pending.current = true;
    const result = write();
    if (typeof result === "boolean") {
      pending.current = false;
      return result;
    }
    setSaving(true);
    return result.finally(() => {
      pending.current = false;
      setSaving(false);
    });
  }
  return {saving, save};
}
