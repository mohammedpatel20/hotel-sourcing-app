// Small hand-written UI primitives (look ported from the MVP shadcn components; no extra deps).
import { forwardRef, useEffect, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";

export const cn = (...v: (string | false | null | undefined)[]) => v.filter(Boolean).join(" ");

const btnBase =
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-xs font-medium transition-colors disabled:pointer-events-none disabled:opacity-50 cursor-pointer";
const btnVariant = {
  default: "bg-slate-900 text-white hover:bg-slate-700",
  outline: "border border-slate-300 bg-white hover:bg-slate-100",
  ghost: "hover:bg-slate-200/70",
  approve: "bg-emerald-600 text-white hover:bg-emerald-700",
  edit: "bg-amber-500 text-white hover:bg-amber-600",
  reject: "bg-rose-600 text-white hover:bg-rose-700",
} as const;
const btnSize = { default: "h-8 px-3", sm: "h-7 px-2", lg: "h-10 px-4 text-sm", icon: "h-8 w-8" } as const;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof btnVariant;
  size?: keyof typeof btnSize;
}
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant = "default", size = "default", type = "button", ...p }, ref) => (
  <button ref={ref} type={type} className={cn(btnBase, btnVariant[variant], btnSize[size], className)} {...p} />
));
Button.displayName = "Button";

const badgeTone = {
  gray: "bg-slate-200 text-slate-700",
  green: "bg-emerald-100 text-emerald-800",
  amber: "bg-amber-100 text-amber-800",
  red: "bg-rose-100 text-rose-800",
  blue: "bg-blue-100 text-blue-800",
} as const;
export type Tone = keyof typeof badgeTone;
export function Badge({ className, tone = "gray", ...p }: HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return <span className={cn("inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium leading-4", badgeTone[tone], className)} {...p} />;
}

const field = "w-full rounded-md border border-slate-300 bg-white px-2.5 text-xs placeholder:text-slate-400 disabled:opacity-50";
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className, ...p }, ref) => (
  <input ref={ref} className={cn(field, "h-8", className)} {...p} />
));
Input.displayName = "Input";
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...p }, ref) => (
  <textarea ref={ref} className={cn(field, "py-1.5", className)} {...p} />
));
Textarea.displayName = "Textarea";
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(({ className, ...p }, ref) => (
  <select ref={ref} className={cn(field, "h-8 pr-6", className)} {...p} />
));
Select.displayName = "Select";

/** Modal on the native <dialog> element (focus trap, Esc, backdrop built in). */
export function Dialog({ open, onClose, title, description, children, testId }: {
  open: boolean; onClose: () => void; title: string; description?: ReactNode; children: ReactNode; testId?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      data-testid={testId}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className="m-auto w-[calc(100vw-2rem)] max-w-xl rounded-lg bg-white p-0 shadow-xl"
    >
      {open && (
        <div className="relative max-h-[90vh] overflow-auto p-4">
          <h2 className="text-sm font-semibold">{title}</h2>
          {description && <div className="mt-1 text-xs text-slate-500">{description}</div>}
          <button type="button" aria-label="Close" onClick={onClose} className="absolute right-3 top-3 cursor-pointer rounded px-1.5 text-slate-500 hover:bg-slate-100">x</button>
          <div className="mt-3">{children}</div>
        </div>
      )}
    </dialog>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  return <p role="alert" className="text-xs text-rose-600">{children}</p>;
}
