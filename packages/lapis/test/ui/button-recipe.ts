import { variants } from "@lapisui/core";
export const buttonVariants = variants({
  base: "flex flex-row items-center justify-center gap-2 font-medium transition duration-150 ease-spring-snappy active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
  variants: {
    variant: {
      primary: "bg-primary text-primary-fg hover:bg-primary/90 shadow-xs",
      secondary: "bg-secondary text-secondary-fg hover:bg-secondary/80",
      outline: "border border-border bg-surface text-fg hover:bg-accent hover:text-accent-fg",
      ghost: "text-fg hover:bg-accent hover:text-accent-fg",
      destructive: "bg-destructive text-destructive-fg hover:bg-destructive/90",
    },
    size: {
      sm: "h-8 px-3 text-xs rounded-md",
      md: "h-10 px-4 text-sm rounded-lg",
      lg: "h-12 px-6 text-base rounded-xl",
      icon: "size-10 rounded-lg",
    },
  },
  defaultVariants: { variant: "primary", size: "md" },
});
