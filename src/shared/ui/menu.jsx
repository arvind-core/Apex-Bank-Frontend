import { DropdownMenu } from "radix-ui";

export function Menu({
  trigger,
  label,
  children,
  value,
  onValueChange,
  onCloseAutoFocus,
  options,
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          className="menu"
          aria-label={label}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          {options ? (
            <DropdownMenu.RadioGroup
              value={value}
              onValueChange={onValueChange}
            >
              {options.map((option) => (
                <DropdownMenu.RadioItem
                  key={option.value}
                  value={option.value}
                  className="menu-item"
                >
                  <span className="menu-indicator">
                    <DropdownMenu.ItemIndicator>✓</DropdownMenu.ItemIndicator>
                  </span>
                  {option.label}
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
          ) : (
            children
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function MenuItem({ children, ...props }) {
  return (
    <DropdownMenu.Item className="menu-item" {...props}>
      {children}
    </DropdownMenu.Item>
  );
}
