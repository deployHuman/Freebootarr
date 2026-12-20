"use client";

import { LibraryWorkspace } from "../../components/library/LibraryWorkspace";

/**
 * The catalog. `/` renders the same component after setup; the two routes
 * exist so a link stays stable whether or not the start page is the library.
 */
export default function LibraryPage() {
  return <LibraryWorkspace />;
}
