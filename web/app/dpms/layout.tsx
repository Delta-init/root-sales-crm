"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { AxiosError } from "axios";
import { Loader2, ServerCrash } from "lucide-react";
import { apiErrorMessage } from "@/lib/axios";
import { DpmsShell } from "@/components/dpms/DpmsShell";
import { useAuth } from "@/providers/AuthProvider";
import { get, type Me } from "@/components/dpms/api";

/*
 * DPMS — Delta Performance Management System, an org that lives inside Root (2026-12-17).
 *
 * Outside the (dashboard) group so it has its own frame, like the Report Org.
 * Task 03: whoever DPMS's API lets in (GET /dpms/me): Root root admins while DPMS runs in root_only mode, and
 * people with a DPMS grant once grants mode is on. The menu follows their permissions. This is convenience:
 * the API checks every request itself.
 */
export default function DpmsLayout({ children }: { children: React.ReactNode }) {
  const { admin, isLoading } = useAuth();
  const router = useRouter();
  const me = useQuery({ queryKey: ["dpms", "me"], queryFn: () => get<Me>("/me"), enabled: !!admin, retry: false, staleTime: 60_000 });
  const allowed = !!me.data && (me.data.rootAdminBypass || me.data.permissions.length > 0);
  // DPMS refusing everybody because its access-control mode is misconfigured (503) is said, not hidden by a redirect.
  const unavailable = me.error instanceof AxiosError && me.error.response?.status === 503;
  const refused = (!!me.error && !unavailable) || (me.data && !allowed);

  useEffect(() => {
    if (isLoading) return;
    if (!admin) router.replace("/login");
    else if (refused) router.replace("/dashboard");
  }, [admin, refused, isLoading, router]);

  if (unavailable) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-6">
        <div className="max-w-md space-y-2 rounded-lg border p-6 text-sm">
          <p className="flex items-center gap-2 font-medium"><ServerCrash className="h-4 w-4 text-destructive" /> DPMS is unavailable</p>
          <p className="text-muted-foreground">{apiErrorMessage(me.error)}</p>
          <p className="text-muted-foreground">Nothing is shown rather than run with access rules nobody chose. A server administrator must make the server setting match the mode recorded with dpms:set-authz-mode.</p>
        </div>
      </div>
    );
  }
  if (isLoading || !admin || !allowed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  return <DpmsShell permissions={me.data!.permissions}>{children}</DpmsShell>;
}
