"use client";

import { Activity, Flag, MessagesSquare, Mic, PlayCircle, Server, Trophy, Wrench } from "lucide-react";

const mainFeatureCards: { title: string; description: string; Icon: typeof Mic }[] = [
  {
    title: "Telemetry",
    description: "Compare up to four drivers on one lap with speed, throttle, brake, and gear overlays by distance.",
    Icon: Activity,
  },
  {
    title: "Race Summary",
    description: "Generate a one-shot AI race storyboard from lap-markdown exports with timeline, stats, and chapters.",
    Icon: Trophy,
  },
  {
    title: "Driver Insights",
    description: "Get a post-race briefing and session-aware Q&A with suggested prompts when keys are configured.",
    Icon: MessagesSquare,
  },
  {
    title: "Settings",
    description: "Control model defaults, monitor usage, and review session cost estimates while keys stay on the server.",
    Icon: Server,
  },
  {
    title: "Race Replay",
    description: "Step through race evolution with timeline context so incidents and strategy swings are easier to follow.",
    Icon: PlayCircle,
  },
  {
    title: "Race Engineer",
    description: "Ask session-grounded questions and get focused guidance tied to the currently loaded event.",
    Icon: Wrench,
  },
];

const comingSoonFeatures: { title: string; description: string; Icon: typeof Mic }[] = [
  {
    title: "Voice mode",
    description: "Hands-free prompts and narration while you stay on replay and charts.",
    Icon: Mic,
  },
  {
    title: "Qualifying lap tools",
    description: "Sharper lap views and comparisons for qualifying sessions.",
    Icon: Flag,
  },
  {
    title: "Race chat",
    description: "Session-aware discussion built around the race you have loaded.",
    Icon: MessagesSquare,
  },
  {
    title: "World championship tracker",
    description: "Season standings and narratives tied to calendar data.",
    Icon: Trophy,
  },
  {
    title: "MCP servers",
    description: "Plug-in context and tools alongside the dashboard workflow.",
    Icon: Server,
  },
  {
    title: "Improved telemetry",
    description: "Richer traces, overlays, and compare modes on real exports.",
    Icon: Activity,
  },
];

export function AboutMePanel() {
  return (
    <div className="space-y-10 text-[15px] leading-relaxed text-foreground">
      <section>
        <h3 className="text-xs font-bold uppercase tracking-[0.2em] text-muted-foreground">What you get</h3>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          {mainFeatureCards.map(({ title, description, Icon }) => (
            <div
              key={title}
              className="group rounded-xl border border-border/55 bg-card/70 p-4 shadow-sm ring-1 ring-inset ring-black/[0.04] transition-colors hover:border-primary/25 hover:bg-card/90 dark:bg-card/45 dark:ring-white/[0.05] dark:hover:border-primary/30 sm:p-5"
            >
              <div className="flex gap-3.5">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/[0.12] text-primary transition-colors group-hover:bg-primary/[0.18] dark:bg-primary/20">
                  <Icon className="h-5 w-5" aria-hidden />
                </span>
                <div className="min-w-0 space-y-1.5">
                  <h4 className="text-[15px] font-semibold leading-snug text-foreground">{title}</h4>
                  <p className="text-[13px] leading-[1.6] text-muted-foreground">{description}</p>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="about-coming-soon">
        <h3 id="about-coming-soon" className="text-xs font-bold uppercase tracking-[0.2em] text-muted-foreground">
          New features coming
        </h3>

        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {comingSoonFeatures.map(({ title, description, Icon }) => (
            <div
              key={title}
              className="group rounded-xl border border-border/55 bg-card/70 p-4 shadow-sm ring-1 ring-inset ring-black/[0.04] transition-colors hover:border-primary/25 hover:bg-card/90 dark:bg-card/45 dark:ring-white/[0.05] dark:hover:border-primary/30 sm:p-5"
            >
              <div className="flex gap-3.5">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/[0.12] text-primary transition-colors group-hover:bg-primary/[0.18] dark:bg-primary/20">
                  <Icon className="h-5 w-5" aria-hidden />
                </span>
                <div className="min-w-0 space-y-1.5">
                  <h4 className="text-[15px] font-semibold leading-snug text-foreground">{title}</h4>
                  <p className="text-[13px] leading-[1.6] text-muted-foreground">{description}</p>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h3 className="text-xs font-bold uppercase tracking-[0.2em] text-muted-foreground">What it does not do</h3>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-muted-foreground">
          <li>
            It is <strong className="text-foreground">not</strong> affiliated with Formula 1, the teams, or the FIA. Names and marks
            are for identification only.
          </li>
          <li>
            It is <strong className="text-foreground">not</strong> a live broadcast or official timing feed — it explores{" "}
            <strong className="text-foreground">past</strong> sessions from cached data.
          </li>
          <li>
            <strong className="text-foreground">AI can still be wrong.</strong> Use on-screen numbers and official sources for anything
            that matters.
          </li>
          <li>
            A session must be <strong className="text-foreground">loadable in your environment</strong>; if download or cache fails,
            try another event or your network setup.
          </li>
        </ul>
      </section>
    </div>
  );
}
