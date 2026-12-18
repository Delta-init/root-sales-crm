"use client";

import { Button } from "@/components/ui/button";

/** A page of a DPMS list, with the exact total of the whole list (Task 06 correction A5). */
export interface Paged<T> { items: T[]; total: number; page: number; pageSize: number; pages: number }

/** "Showing 51–100 of 2,340", with previous and next. Renders nothing for a list that fits one page. */
export function Pager({ data, onPage }: { data: Pick<Paged<unknown>, "page" | "pages" | "total" | "pageSize"> | undefined; onPage: (page: number) => void }) {
  if (!data || data.total <= data.pageSize) return data ? <p className="pt-2 text-xs text-muted-foreground">{data.total.toLocaleString()} in all</p> : null;
  const first = (data.page - 1) * data.pageSize + 1, last = Math.min(data.total, data.page * data.pageSize);
  return (
    <div className="flex items-center justify-between gap-2 pt-2 text-xs text-muted-foreground">
      <span>Showing {first.toLocaleString()}–{last.toLocaleString()} of {data.total.toLocaleString()}</span>
      <span className="flex items-center gap-1">
        <Button size="sm" variant="outline" disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>Previous</Button>
        <span className="px-1">Page {data.page} of {data.pages}</span>
        <Button size="sm" variant="outline" disabled={data.page >= data.pages} onClick={() => onPage(data.page + 1)}>Next</Button>
      </span>
    </div>
  );
}
