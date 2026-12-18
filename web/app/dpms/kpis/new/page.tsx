"use client";

import { useQuery } from "@tanstack/react-query";
import { Target } from "lucide-react";
import { PageHeader } from "@/components/dpms/parts";
import { get, type Me } from "@/components/dpms/api";
import { KpiWizard } from "@/components/dpms/kpiWizard";
import { EMPTY_DEFINITION } from "@/components/dpms/kpiApi";

export default function NewKpiPage() {
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me") });
  return (
    <div className="space-y-6">
      <PageHeader icon={Target} title="Create a KPI" description="Eight steps, in plain words. Save a draft at any time; the checks tell you what is left before it can go to review." />
      {me.data && <KpiWizard initial={EMPTY_DEFINITION} perms={new Set(me.data.permissions)} />}
    </div>
  );
}
