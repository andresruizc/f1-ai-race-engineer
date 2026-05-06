/**
 * Optional public strings (Next.js inlines NEXT_PUBLIC_* at build time).
 *
 * Sensible defaults match the shipped author profile so the Contact tab reads
 * complete out of the box; forks override with their own NEXT_PUBLIC_* values.
 *
 * For author fields except the display name: if an env var is **set** (even to an
 * empty string), its trimmed value wins — so `NEXT_PUBLIC_SITE_AUTHOR_PHOTO_URL=`
 * can hide the portrait on a fork build.
 */
function firstNonEmpty(raw: string | undefined, fallback: string): string {
  const v = (raw ?? "").trim();
  return v || fallback;
}

function envTrimOrDefault(raw: string | undefined, fallback: string): string {
  if (raw === undefined) return fallback;
  return raw.trim();
}

/** Shipped defaults — override per deployment via NEXT_PUBLIC_SITE_AUTHOR_* etc. */
const DEFAULT_AUTHOR = {
  name: "Andrés Ruiz Calvo",
  /** One line under the name on Contact (optional via env). */
  tagline:
    "AI/ML engineer — production GenAI at IBM · Ad Astra AI · teaching ML at UAX",
  bio: [
    "AI Engineer at IBM where I architect production-grade Generative AI systems for IBM customers and business partners.",
    "Beyond my work at IBM, I maintain Ad Astra AI—a technical blog documenting production-ready AI engineering projects, sharing deep-dives on building, deploying, and scaling real-world AI systems. My flagship project, SentiWiki AI, is an end-to-end agentic RAG system deployed on AWS ECS for querying ESA Copernicus Sentinel mission documentation.",
    "Previously, one year as a Solutions Architect at Huawei gave me deep expertise in cloud architectures, which I've further validated through AWS certifications (ML Specialty, Solutions Architect Associate, AI Practitioner) and Databricks Data Engineer certification.",
    "Currently also an Associate Professor in Machine Learning at UAX University, where I designed and deliver comprehensive curricula for Machine Learning I & Machine Learning II courses to 20+ undergraduate students in the AI & Computation degree program.",
  ].join("\n\n"),
  photoUrl: "https://andresrcv.com/profile.jpg",
  websiteUrl: "https://andresrcv.com/",
  githubUrl: "https://github.com/andresruizc",
  linkedinUrl: "https://www.linkedin.com/in/andresruizcalvo/",
  /** Newsletter / writing (shown when URL non-empty). */
  newsletterUrl: "https://adastraai.substack.com/",
  newsletterLabel: "Ad Astra AI",
} as const;

/** Default public repo for Contact + README-style links; forks override with NEXT_PUBLIC_REPO_URL. */
const DEFAULT_REPO_URL = "https://github.com/andresruizc/f1-ai-assistant" as const;

export function getPublicSiteConfig() {
  return {
    authorName: firstNonEmpty(process.env.NEXT_PUBLIC_SITE_AUTHOR_NAME, DEFAULT_AUTHOR.name),
    authorTagline: envTrimOrDefault(process.env.NEXT_PUBLIC_SITE_AUTHOR_TAGLINE, DEFAULT_AUTHOR.tagline),
    authorBio: envTrimOrDefault(process.env.NEXT_PUBLIC_SITE_AUTHOR_BIO, DEFAULT_AUTHOR.bio),
    authorPhotoUrl: envTrimOrDefault(process.env.NEXT_PUBLIC_SITE_AUTHOR_PHOTO_URL, DEFAULT_AUTHOR.photoUrl),
    authorWebsiteUrl: envTrimOrDefault(process.env.NEXT_PUBLIC_SITE_AUTHOR_WEBSITE_URL, DEFAULT_AUTHOR.websiteUrl),
    authorGithubUrl: envTrimOrDefault(process.env.NEXT_PUBLIC_SITE_AUTHOR_GITHUB_URL, DEFAULT_AUTHOR.githubUrl),
    authorLinkedinUrl: envTrimOrDefault(process.env.NEXT_PUBLIC_SITE_AUTHOR_LINKEDIN_URL, DEFAULT_AUTHOR.linkedinUrl),
    authorNewsletterUrl: envTrimOrDefault(
      process.env.NEXT_PUBLIC_SITE_AUTHOR_NEWSLETTER_URL,
      DEFAULT_AUTHOR.newsletterUrl,
    ),
    authorNewsletterLabel: envTrimOrDefault(
      process.env.NEXT_PUBLIC_SITE_AUTHOR_NEWSLETTER_LABEL,
      DEFAULT_AUTHOR.newsletterLabel,
    ),
    contactEmail: (process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "").trim(),
    contactEmailSecondary: (process.env.NEXT_PUBLIC_CONTACT_EMAIL_SECONDARY ?? "").trim(),
    repoUrl: firstNonEmpty(process.env.NEXT_PUBLIC_REPO_URL, DEFAULT_REPO_URL),
  };
}
