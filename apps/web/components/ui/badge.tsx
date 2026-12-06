import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/ui/cn";

const badgeVariants = cva("inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium leading-4", {
  variants: {
    tone: {
      gray: "bg-slate-200 text-slate-700",
      green: "bg-emerald-100 text-emerald-800",
      amber: "bg-amber-100 text-amber-800",
      red: "bg-rose-100 text-rose-800",
      blue: "bg-blue-100 text-blue-800",
    },
  },
  defaultVariants: { tone: "gray" },
});

export function Badge({
  className,
  tone,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}
