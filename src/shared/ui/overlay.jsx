import { Dialog as Primitive } from "radix-ui";
import { X } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "./button";
import { cn } from "./utils";

export function Overlay({
  trigger,
  title,
  description,
  children,
  drawer,
  open,
  onOpenChange,
  busy = false,
  onOpenAutoFocus,
  onCloseAutoFocus,
}) {
  return (
    <Primitive.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <Primitive.Trigger asChild>{trigger}</Primitive.Trigger>}
      <Primitive.Portal>
        <Primitive.Overlay className="scrim" />
        <Primitive.Content
          className={cn("dialog", drawer && "drawer")}
          onOpenAutoFocus={onOpenAutoFocus}
          onCloseAutoFocus={onCloseAutoFocus}
          onEscapeKeyDown={(event) => {
            if (busy) event.preventDefault();
          }}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <div className="dialog-heading">
            <Primitive.Title>{title}</Primitive.Title>
            <Primitive.Close asChild>
              <Button
                variant="ghost"
                className="icon-button"
                aria-label="Close"
                disabled={busy}
              >
                <X />
              </Button>
            </Primitive.Close>
          </div>
          <Primitive.Description className="muted">
            {description}
          </Primitive.Description>
          {children}
        </Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  );
}

export function ConfirmDialog({
  trigger,
  title,
  description,
  confirmLabel,
  onConfirm,
  open: controlledOpen,
  onOpenChange,
  onCloseAutoFocus,
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const submitting = useRef(false);

  async function confirm() {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError(false);
    try {
      await onConfirm();
      setOpen(false);
    } catch {
      setError(true);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <Overlay
      trigger={trigger}
      title={title}
      description={description}
      open={open}
      busy={busy}
      onCloseAutoFocus={onCloseAutoFocus}
      onOpenChange={(next) => {
        if (!submitting.current) {
          setOpen(next);
          setError(false);
        }
      }}
    >
      {error && (
        <p role="alert" className="feedback-error">
          The request could not be confirmed. Please try again.
        </p>
      )}
      <div className="dialog-actions">
        <Primitive.Close asChild>
          <Button variant="secondary" disabled={busy}>
            Cancel
          </Button>
        </Primitive.Close>
        <Button onClick={confirm} disabled={busy}>
          {busy ? "Please wait…" : confirmLabel}
        </Button>
      </div>
    </Overlay>
  );
}
