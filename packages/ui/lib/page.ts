/** The paging envelope every server list that pages returns. */
export interface PageWindow {
  limit: number;
  offset: number;
  total: number;
  returned: number;
}
