import { useSyncExternalStore } from "react";
import { ChevronDown, Monitor, Moon, Sun } from "lucide-react";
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
