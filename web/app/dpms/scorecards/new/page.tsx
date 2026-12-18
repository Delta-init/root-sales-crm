"use client";

import { useQuery } from "@tanstack/react-query";
import { ClipboardList } from "lucide-react";
import { PageHeader } from "@/components/dpms/parts";
import { get, type Me } from "@/components/dpms/api";
import { TemplateBuilder } from "@/components/dpms/scorecardBuilder";
import { EMPTY_TEMPLATE } from "@/components/dpms/scorecardApi";

export default function NewTemplatePage() {
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me") });
  return (
    <div className="space-y-6">
      <PageHeader icon={ClipboardList} title="Create a scorecard template" description="Six steps. Save a draft at any time: the checks show what is left before it can go to review. Publication needs an independent review and management approval." />
      {me.data && <TemplateBuilder initial={EMPTY_TEMPLATE} perms={new Set(me.data.permissions)} wizard />}
    </div>
  );
}
