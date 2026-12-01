// Keyword rules for putting catalog items into categories.
// An item can land in several categories. Matching is on whole words in
// name + description + repo topics, lowercased. Edit freely: this file is
// the "catalogue" — PRs that improve it are the easiest way to contribute.

export const CATEGORIES = {
  "Development": ["coding", "refactor", "debug", "lint", "test", "testing", "tdd", "git", "commit", "pull request", "pr", "review", "typescript", "python", "rust", "golang", "java", "react", "frontend", "backend", "api", "sdk", "cli", "devops", "ci", "docker", "kubernetes", "terraform"],
  "Documents & Office": ["pdf", "docx", "word", "excel", "xlsx", "spreadsheet", "pptx", "powerpoint", "slides", "presentation", "markdown", "notion", "docs", "document", "report"],
  "Design & UI": ["design", "ui", "ux", "figma", "css", "tailwind", "theme", "brand", "branding", "typography", "frontend-design", "canvas", "icon", "logo"],
  "Data & Analytics": ["data", "sql", "database", "postgres", "analytics", "chart", "visualization", "dataviz", "pandas", "csv", "etl", "dashboard", "bigquery"],
  "AI & Agents": ["llm", "llms", "prompt", "prompts", "prompt engineering", "mcp", "rag", "embedding", "embeddings", "subagent", "subagents", "multi-agent", "openai", "eval", "evals", "fine-tuning", "machine learning", "ml"],
  "Media & Creative": ["video", "audio", "image", "images", "music", "animation", "3d", "art", "gif", "photo", "podcast", "youtube", "voice", "generative"],
  "Writing & Content": ["writing", "write", "blog", "copywriting", "content", "seo", "email", "newsletter", "translation", "translate", "editing", "story"],
  "Research & Learning": ["research", "search", "web", "scrape", "scraping", "paper", "papers", "arxiv", "learn", "learning", "study", "tutor", "summarize"],
  "Productivity & Workflow": ["productivity", "workflow", "automation", "automate", "task", "todo", "calendar", "meeting", "notes", "planning", "project management", "jira", "linear", "slack"],
  "Security": ["security", "vulnerability", "pentest", "audit", "secrets", "owasp", "threat", "ctf"],
  "Business & Marketing": ["marketing", "sales", "finance", "legal", "contract", "startup", "product", "pricing", "crm", "customer", "growth"],
};

const compiled = Object.entries(CATEGORIES).map(([cat, words]) => [
  cat,
  words.map((w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`)),
]);

// Words every item in this catalog shares; they say nothing about the category.
const GENERIC = /\b(claude[ -]?code|claude|anthropic|agent[ -]?skills?|ai[ -]?agents?|coding[ -]?agents?|agents?|skills?|plugins?|marketplace|cli)\b/g;

export function categorize(...texts) {
  const hay = texts.flat().filter(Boolean).join(" ").toLowerCase().replace(GENERIC, " ");
  const cats = compiled.filter(([, res]) => res.some((re) => re.test(hay))).map(([c]) => c);
  return cats.length ? cats : ["Other"];
}
