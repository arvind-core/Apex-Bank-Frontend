import { Slot } from "radix-ui";
import { cva } from "class-variance-authority";
import { cn } from "./utils";

const variants = cva("button", {
  variants: {
    variant: {
      primary: "button-primary",
      secondary: "button-secondary",
      destructive: "button-destructive",
      ghost: "button-ghost",
    },
  },
  defaultVariants: { variant: "primary" },
});

export function Button({
  asChild = false,
  className,
  variant,
  type = "button",
  ...props
}) {
  const Component = asChild ? Slot.Root : "button";
  return (
    <Component
      className={cn(variants({ variant }), className)}
      {...(!asChild && { type })}
      {...props}
    />
  );
}
