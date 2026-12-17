"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { DpmsShell } from "@/components/dpms/DpmsShell";
import { useAuth } from "@/providers/AuthProvider";

/*
 * DPMS — Delta Performance Management System, an org that lives inside Root (2026-12-17).
 *
 * Outside the (dashboard) group so it has its own frame, like the Report Org.
 * Root admins only until DPMS's own scoped permissions exist; the API refuses
 * everybody else as well, which is the check that actually protects the data.
 */
export default function DpmsLayout({ children }: { children: React.ReactNode }) {
  const { admin, isLoading } = useAuth();
  const router = useRouter();
  const allowed = admin?.role === "root_admin";

  useEffect(() => {
    if (isLoading) return;
    if (!admin) router.replace("/login");
    else if (!allowed) router.replace("/dashboard");
  }, [admin, allowed, isLoading, router]);

  if (isLoading || !admin || !allowed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  return <DpmsShell>{children}</DpmsShell>;
}
