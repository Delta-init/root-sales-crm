"use client";

/* Shared parts of the Data Sources screens (DPMS Tasks 04A, 04B). */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { X } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, apiErrorMessage } from "@/lib/axios";
import { cn } from "@/lib/utils";

/** A write, with the server's answer as a toast and the screens refreshed. */
export function useWrite<T = unknown>(fn: (x: T) => Promise<unknown>, ok: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => { toast.success(ok); qc.invalidateQueries({ queryKey: ["dpms", "data"] }); },
    onError: (e) => {
      const problems = (e as { response?: { data?: { problems?: string[] } } }).response?.data?.problems;
      toast.error(problems?.length ? `${apiErrorMessage(e, "Refused")}: ${problems.join("; ")}` : apiErrorMessage(e, "Refused"));
    },
  });
}
export const post = (path: string, body?: unknown) => api.post(`/dpms${path}`, body).then((r) => r.data);
export const put = (path: string, body?: unknown) => api.put(`/dpms${path}`, body).then((r) => r.data);

export function ReasonAction({ label, placeholder, onConfirm, tone = "default", busy }: { label: string; placeholder: string; onConfirm: (reason: string) => void; tone?: "default" | "destructive"; busy?: boolean }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  if (!open) return <Button variant="ghost" size="sm" className={tone === "destructive" ? "text-destructive" : "text-primary"} onClick={() => setOpen(true)}>{label}</Button>;
  return (
    <div className="ml-auto flex w-64 flex-col gap-1.5 text-left">
      <Input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder={placeholder} className="h-8 text-xs" />
      <div className="flex justify-end gap-1">
        <Button variant="ghost" size="sm" onClick={() => { setOpen(false); setReason(""); }}>Cancel</Button>
        <Button variant={tone === "destructive" ? "destructive" : "default"} size="sm" disabled={busy || reason.trim().length < 5} onClick={() => { onConfirm(reason.trim()); setOpen(false); setReason(""); }}>{label}</Button>
      </div>
    </div>
  );
}

export function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return <label className={cn("block text-sm text-muted-foreground", className)}>{label}<div className="mt-1">{children}</div></label>;
}

export function FormCard({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Card className="border-primary/50">
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></Button>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm md:grid-cols-2">{children}</CardContent>
    </Card>
  );
}

