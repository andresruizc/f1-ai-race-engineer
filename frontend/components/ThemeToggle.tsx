"use client";

import { Button } from "@/components/ui/button";
import { Moon, Sun } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTheme } from "@/lib/use-theme";

export function ThemeToggle({
  className = "",
  subtle = false,
}: {
  className?: string;
  subtle?: boolean;
}) {
  const { theme, toggleTheme, mounted } = useTheme();
  const baseClass = subtle
    ? "h-7 w-7 rounded-full border border-border/60 bg-card/45 text-muted-foreground opacity-60 hover:opacity-100 hover:bg-card/75 hover:text-foreground"
    : "h-9 w-9";
  const combinedClass = cn(baseClass, className);

  if (!mounted) {
    // Return a placeholder to prevent layout shift
    return (
      <Button
        variant="ghost"
        size="icon"
        className={combinedClass}
        aria-label="Toggle theme"
        disabled
      >
        <Sun className="h-4 w-4" />
      </Button>
    );
  }

  const isDark = theme === "dark";

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={toggleTheme}
      className={combinedClass}
      aria-label={`Switch to ${isDark ? "light" : "dark"} mode`}
      title={`Current: ${isDark ? "Dark" : "Light"} mode. Click to toggle.`}
    >
      {isDark ? (
        <Sun className="h-4 w-4 transition-all" />
      ) : (
        <Moon className="h-4 w-4 transition-all" />
      )}
    </Button>
  );
}

