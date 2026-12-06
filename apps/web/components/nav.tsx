"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ClipboardCheck, ListChecks, LogOut, Hotel } from "lucide-react";
import { cn } from "@/lib/ui/cn";
import { signOut } from "@/lib/ui/auth";
import { Button } from "@/components/ui/button";

const links = [
  { href: "/", label: "Hotels", icon: Hotel },
  { href: "/review", label: "Review", icon: ClipboardCheck },
  { href: "/jobs", label: "Jobs", icon: ListChecks },
];

export function Nav() {
  const path = usePathname();
  const router = useRouter();
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
      <div className="mx-auto flex h-11 max-w-[1800px] items-center gap-3 px-3">
        <span className="text-sm font-semibold">Hotel Video QC</span>
        <nav className="flex gap-1">
          {links.map(({ href, label, icon: Icon }) => {
            const active = href === "/" ? path === "/" || path.startsWith("/hotels") : path.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                className={cn(
                  "flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium",
                  active ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100",
                )}
              >
                <Icon size={14} />
                <span>{label}</span>
              </Link>
            );
          })}
        </nav>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          onClick={async () => {
            await signOut();
            router.push("/login");
          }}
        >
          <LogOut size={14} />
          <span className="hidden sm:inline">Sign out</span>
        </Button>
      </div>
    </header>
  );
}
