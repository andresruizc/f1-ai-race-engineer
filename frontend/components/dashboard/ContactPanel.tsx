"use client";

import Image from "next/image";
import { BookOpen, ExternalLink, Github, Globe, Linkedin } from "lucide-react";
import { getPublicSiteConfig } from "@/lib/site-config";

export function ContactPanel() {
  const {
    authorName,
    authorTagline,
    authorBio,
    authorPhotoUrl,
    authorWebsiteUrl,
    authorGithubUrl,
    authorLinkedinUrl,
    authorNewsletterUrl,
    authorNewsletterLabel,
  } = getPublicSiteConfig();

  const linkStyle =
    "flex h-full min-h-[4.75rem] w-full items-start gap-2 rounded-lg border border-border/60 bg-background/60 px-3 py-2.5 text-sm font-medium text-foreground shadow-sm transition-colors hover:border-primary/35 hover:bg-primary/[0.06] hover:text-primary dark:bg-card/40 sm:min-h-[5rem] sm:items-center sm:gap-1.5";

  type SocialRow = {
    label: string;
    href: string;
    Icon: typeof Globe;
    description: string;
  };

  const socialRows: SocialRow[] = [
    authorWebsiteUrl && {
      label: "Website",
      href: authorWebsiteUrl,
      Icon: Globe,
      description: "Profile, projects, and longer-form background",
    },
    authorNewsletterUrl && {
      label: authorNewsletterLabel || "Newsletter",
      href: authorNewsletterUrl,
      Icon: BookOpen,
      description: "Ad Astra AI — engineering GenAI beyond the demo",
    },
    authorGithubUrl && {
      label: "GitHub",
      href: authorGithubUrl,
      Icon: Github,
      description: "Code and experiments",
    },
    authorLinkedinUrl && {
      label: "LinkedIn",
      href: authorLinkedinUrl,
      Icon: Linkedin,
      description: "Professional updates and messages",
    },
  ].filter((x): x is SocialRow => Boolean(x));

  const bioParagraphs = authorBio
    .split(/\n\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  return (
    <div className="space-y-8 text-[15px] leading-relaxed text-foreground">
      <section className="rounded-2xl border border-border/55 bg-card/70 p-7 shadow-md ring-1 ring-inset ring-black/[0.03] dark:bg-card/50 dark:ring-white/[0.05] sm:p-9">
        <div className="flex flex-col gap-8 sm:gap-10">
          {authorPhotoUrl ? (
            <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start sm:gap-6 lg:gap-8">
              <div className="relative shrink-0">
                <div className="absolute -inset-0.5 rounded-[1.25rem] bg-gradient-to-br from-primary/45 via-primary/15 to-transparent opacity-80 blur-[1px] dark:from-primary/50 dark:via-primary/25" aria-hidden />
                <div className="relative overflow-hidden rounded-2xl border border-border/60 bg-muted/25 shadow-lg ring-2 ring-background dark:ring-background">
                  <Image
                    src={authorPhotoUrl}
                    alt={authorName ? `${authorName} portrait` : "Author portrait"}
                    width={160}
                    height={160}
                    className="h-32 w-32 object-cover sm:h-36 sm:w-36 lg:h-40 lg:w-40"
                    sizes="(max-width: 1024px) 160px, 160px"
                    priority={false}
                  />
                </div>
              </div>
              <header className="min-w-0 flex-1 space-y-3 text-center sm:space-y-4 sm:text-left">
                <p className="text-xs font-bold uppercase tracking-[0.2em] text-primary">About me</p>
                <h2 className="text-balance text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
                  {authorName || "Author"}
                </h2>
              </header>
            </div>
          ) : (
            <header className="space-y-3 sm:space-y-4">
              <p className="text-xs font-bold uppercase tracking-[0.2em] text-primary">About me</p>
              <h2 className="text-balance text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
                {authorName || "Author"}
              </h2>
            </header>
          )}

          <div className="min-w-0 space-y-6 text-center sm:text-left lg:space-y-7">
              {authorTagline ? (
                <p className="w-full rounded-lg border border-border/50 bg-muted/30 px-4 py-3 text-[15px] font-semibold leading-snug text-primary/95 sm:text-base">
                  {authorTagline}
                </p>
              ) : null}

              {bioParagraphs.length > 0 ? (
                <div className="w-full min-w-0 text-left">
                  <div className="space-y-5 rounded-xl border border-border/50 bg-muted/[0.14] px-4 py-5 shadow-sm sm:space-y-6 sm:py-6">
                    {bioParagraphs.map((para, i) => (
                      <p
                        key={i}
                        className="text-pretty text-[14px] leading-[1.72] text-muted-foreground sm:text-[15px] sm:leading-[1.75]"
                      >
                        {para}
                      </p>
                    ))}
                  </div>
                </div>
              ) : null}

              {socialRows.length > 0 ? (
                <div className="space-y-3 pt-2">
                  <p className="text-center text-xs font-bold uppercase tracking-[0.2em] text-muted-foreground sm:text-left">
                    Elsewhere
                  </p>
                  <ul className="mx-auto grid max-w-2xl grid-cols-1 gap-3 pt-1 sm:mx-0 sm:max-w-none sm:grid-cols-2 sm:gap-4 sm:[grid-template-columns:minmax(0,1fr)_minmax(0,1fr)]">
                    {socialRows.map(({ label, href, Icon, description }, i) => {
                      const isLastOdd =
                        socialRows.length > 1 &&
                        socialRows.length % 2 === 1 &&
                        i === socialRows.length - 1;
                      return (
                        <li
                          key={label}
                          className={
                            isLastOdd
                              ? "sm:col-span-2 sm:flex sm:justify-center"
                              : "min-w-0"
                          }
                        >
                          <a
                            href={href}
                            className={
                              isLastOdd
                                ? `${linkStyle} sm:max-w-[calc(50%-0.5rem)]`
                                : linkStyle
                            }
                            rel="noopener noreferrer"
                            target="_blank"
                          >
                            <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                            <span className="min-w-0 flex-1 text-left">
                              <span className="block font-semibold">{label}</span>
                              <span className="mt-1 block text-[11px] font-normal leading-snug text-muted-foreground">
                                {description}
                              </span>
                            </span>
                            <ExternalLink className="ml-auto h-3.5 w-3.5 shrink-0 self-center opacity-60" aria-hidden />
                          </a>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ) : null}
          </div>

        </div>
      </section>
    </div>
  );
}
