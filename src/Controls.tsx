import { Moon, Scroll, Sun } from "lucide-preact";
import { cycleTheme, theme } from "./state.ts";

const THEME_ICON = { light: Sun, dark: Moon, paper: Scroll };

export function ThemeButton() {
  const Icon = THEME_ICON[theme.value];
  return (
    <button type="button" class="icon" aria-label="Theme" onClick={cycleTheme}>
      <Icon />
    </button>
  );
}
