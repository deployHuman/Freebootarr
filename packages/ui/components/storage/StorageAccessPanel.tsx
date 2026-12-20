"use client";

import { useId } from "react";
import { STORAGE_MOUNT_CHECK_ROUTE } from "../../lib/storage-view";
import type { StorageMountCheckResponse } from "../../lib/types";
import { useApi } from "../../lib/useApi";
import { ModalDialog } from "../controls/ModalDialog";
import { Button, ErrorNote, Loading } from "../ui";
import { StorageAccessGuide } from "./StorageAccessGuide";
import styles from "./storage-access.module.css";

export function StorageAccessPanel({ path, onRecheck, onClose }: {
  path: string;
  onRecheck?: () => void;
  onClose: () => void;
}) {
  const heading = useId();
  const query = new URLSearchParams({ path });
  const check = useApi<StorageMountCheckResponse>(`${STORAGE_MOUNT_CHECK_ROUTE}?${query}`);
  return (
    <ModalDialog className={styles.dialog} labelledBy={heading} onClose={onClose}>
      <header className={styles.header}>
        <h2 id={heading}>Access check for <code>{path}</code></h2>
        <Button small variant="ghost" onClick={onClose}>Close</Button>
      </header>
      <div className={`${styles.body} stack`}>
        {check.loading ? <Loading label="Checking access inside Freebootarr automatically" /> :
          check.error !== null ? <ErrorNote>{check.error}</ErrorNote> :
          check.data !== null && <StorageAccessGuide result={check.data} />}
      </div>
      <footer className={styles.footer}>
        <Button variant="primary" small disabled={check.loading} onClick={() => { onRecheck?.(); check.reload(); }}>
          Check again
        </Button>
      </footer>
    </ModalDialog>
  );
}
