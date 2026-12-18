import * as React from "react";
import { cn } from "@/lib/ui/cn";

const base =
  "w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs placeholder:text-slate-400 disabled:opacity-50";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...p }, ref) => <input ref={ref} className={cn(base, "h-8", className)} {...p} />,
);
Input.displayName = "Input";

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  ({ className, ...p }, ref) => <textarea ref={ref} className={cn(base, "py-1.5", className)} {...p} />,
);
Textarea.displayName = "Textarea";

/** Native select styled to match (keeps mobile pickers and a11y simple). */
export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, ...p }, ref) => <select ref={ref} className={cn(base, "h-8 pr-6", className)} {...p} />,
);
Select.displayName = "Select";
