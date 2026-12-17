import Link from "next/link";
import { ArrowRight, Award, Building2, Users } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";

/**
 * The Performance Org's card on the Organisations page (2026-12-17). Like the
 * Report Org's: an org inside Root, so it opens Root's own pages rather than
 * sending anybody to another system.
 */
export function DpmsCard() {
  return (
    <Card className="group h-full border-violet-500/40 transition-colors hover:border-violet-500/80">
      <CardContent className="flex h-full flex-col p-4">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-violet-500/10">
            <Award className="h-4 w-4 text-violet-500" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-lg font-semibold leading-tight text-foreground">Performance Org</p>
            <p className="text-xs text-muted-foreground">DPMS · built in Root</p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <span className="flex items-center gap-1"><Building2 className="h-3 w-3" /> Organization from HRMS</span>
          <span className="flex items-center gap-1"><Users className="h-3 w-3" /> Every company</span>
        </div>
        <Link href="/dpms" className="mt-auto inline-flex items-center gap-1 pt-4 text-xs text-violet-600 transition-colors hover:text-violet-500 dark:text-violet-400">
          Open workspace
          <ArrowRight className="h-3 w-3" />
        </Link>
      </CardContent>
    </Card>
  );
}
