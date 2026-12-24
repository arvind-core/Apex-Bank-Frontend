import { useSyncExternalStore } from "react";
import { DropdownMenu } from "radix-ui";
import { ChevronRight, ChevronDown, Monitor, Moon, Sun } from "lucide-react";
import { Button } from "./button";
import { Menu } from "./menu";

const themes = [
  { value: "dark", label: "Dark", icon: Moon },
  { value: "light", label: "Light", icon: Sun },
  { value: "system", label: "System", icon: Monitor },
];

export function ThemeControl({ theme }) {
  const preference = useSyncExternalStore(theme.subscribe, theme.get);
  const { icon: Icon, label } = themes.find(
    ({ value }) => value === preference,
  );
  return (
    <Menu
      trigger={
        <Button
          variant="ghost"
          className="theme-button"
          aria-label={`Theme: ${label}`}
        >
          <Icon />
          <span>{label}</span>
          <ChevronDown size={14} />
        </Button>
      }
      label="Theme"
      value={preference}
      onValueChange={theme.set}
      options={themes}
    />
  );
}

export function ThemeMenu({ theme }) {
  const preference = useSyncExternalStore(theme.subscribe, theme.get);
  return (
    <DropdownMenu.Sub>
      <DropdownMenu.SubTrigger className="menu-item">
        Theme <ChevronRight size={16} aria-hidden="true" />
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent
          sideOffset={4}
          className="menu"
          aria-label="Theme"
        >
          <DropdownMenu.RadioGroup value={preference} onValueChange={theme.set}>
            {themes.map(({ value, label }) => (
              <DropdownMenu.RadioItem
                key={value}
                className="menu-item"
                value={value}
              >
                <span className="menu-indicator">
                  <DropdownMenu.ItemIndicator>✓</DropdownMenu.ItemIndicator>
                </span>
                {label}
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  );
}
