/**
 * Intelligence Card Parser
 * Parses Claude Code's native MEMORY.md and governance.json into structured intelligence cards
 */

import * as fs from "fs/promises";
import * as path from "path";
import { isSampleConstitution } from "../core/sample-texts";
import { claudeMemoryPath, readNotes } from "../services/claude-memory";
import { readCapped } from "../services/contained-fs";

export interface IntelligenceCard {
  id: string;
  title: string;
  category: "rule" | "decision" | "pattern" | "discovery" | "architecture";
  content: string;
  priority: "critical" | "high" | "medium" | "low";
  estimatedTokens: number;
  source: "native-memory" | "governance" | "project-state";
  tags: string[];
  lastUpdated: string;
}

export interface IntelligenceCardBudget {
  cards: IntelligenceCard[];
  totalTokens: number;
  cardCount: number;
  /** How many notes of MEMORY.md have no card, because there are too many */
  moreNotes: number;
  categoryCounts: Record<string, number>;
  priorityCounts: Record<string, number>;
}

/**
 * Estimate token count from text (words * 1.3 is a rough approximation)
 */
function estimateTokens(text: string): number {
  const words = text.trim().split(/\s+/).length;
  return Math.ceil(words * 1.3);
}

/**
 * Extract tags from markdown heading text
 */
function extractTags(heading: string, content: string): string[] {
  const tags: string[] = [];

  // Extract from heading
  const headingLower = heading.toLowerCase();
  if (headingLower.includes("critical")) tags.push("critical");
  if (headingLower.includes("rule")) tags.push("rule");
  if (headingLower.includes("decision")) tags.push("decision");
  if (headingLower.includes("architecture")) tags.push("architecture");
  if (headingLower.includes("discovered") || headingLower.includes("discovery")) tags.push("discovery");

  // Extract dates in YYYY-MM-DD format
  const datePattern = /\b20\d{2}-\d{2}-\d{2}\b/g;
  const dates = content.match(datePattern);
  if (dates && dates.length > 0) {
    tags.push(dates[0]); // Add first date as tag
  }

  // Extract common project keywords
  const contentLower = content.toLowerCase();
  if (contentLower.includes("claude code")) tags.push("claude-code");
  if (contentLower.includes("nxtg-forge")) tags.push("nxtg-forge");
  if (contentLower.includes("typescript")) tags.push("typescript");
  if (contentLower.includes("agent")) tags.push("agents");
  if (contentLower.includes("memory")) tags.push("memory");
  if (contentLower.includes("governance")) tags.push("governance");

  return Array.from(new Set(tags)); // Deduplicate
}

/**
 * Determine priority from heading level and keywords
 */
function determinePriority(heading: string, content: string): IntelligenceCard["priority"] {
  const headingLower = heading.toLowerCase();
  const contentLower = content.toLowerCase();

  if (headingLower.includes("critical") || contentLower.includes("blocking")) {
    return "critical";
  }
  if (headingLower.includes("rule") || headingLower.includes("must")) {
    return "critical";
  }
  if (headingLower.includes("decision") || headingLower.includes("architecture")) {
    return "high";
  }
  if (headingLower.includes("discovery") || headingLower.includes("pattern")) {
    return "medium";
  }
  return "low";
}

/**
 * Determine category from heading and content
 */
function determineCategory(heading: string, content: string): IntelligenceCard["category"] {
  const headingLower = heading.toLowerCase();
  const contentLower = content.toLowerCase();

  if (headingLower.includes("rule")) return "rule";
  if (headingLower.includes("decision")) return "decision";
  if (headingLower.includes("pattern")) return "pattern";
  if (headingLower.includes("discovery") || headingLower.includes("discovered")) return "discovery";
  if (headingLower.includes("architecture")) return "architecture";

  // Content-based fallback
  if (contentLower.includes("must") || contentLower.includes("never")) return "rule";
  if (contentLower.includes("decided") || contentLower.includes("choice")) return "decision";

  return "pattern";
}

/**
 * Parse a markdown section into an intelligence card
 */
function parseSection(
  heading: string,
  content: string,
  source: IntelligenceCard["source"],
  lastUpdated: string
): IntelligenceCard | null {
  // Skip empty sections
  const trimmedContent = content.trim();
  if (!trimmedContent) {
    return null;
  }

  // Create distilled content (all of a short one; of a longer one the first 3 sentences or 250 chars, and "..." for the rest)
  let distilledContent = trimmedContent;
  const sentences = trimmedContent.split(/[.!?]\s+/);
  if (sentences.length > 3 && trimmedContent.length > 200) {
    distilledContent = sentences.slice(0, 3).join(". ") + ". ...";
  }
  if (distilledContent.length > 250) {
    distilledContent = distilledContent.substring(0, 247) + "...";
  }

  const category = determineCategory(heading, content);
  const priority = determinePriority(heading, content);
  const tags = extractTags(heading, content);

  return {
    id: `intel-${Date.now()}-${Math.random().toString(36).substring(7)}`,
    title: heading.replace(/^#+\s*/, "").trim(),
    category,
    content: distilledContent,
    priority,
    estimatedTokens: estimateTokens(distilledContent),
    source,
    tags,
    lastUpdated,
  };
}

/** So many cards a file gets at most. */
const MAX_CARDS = 200;

/**
 * Parse MEMORY.md file into intelligence cards
 */
export async function parseMemoryMd(memoryPath: string): Promise<IntelligenceCard[]> {
  return (await readMemoryCards(memoryPath)).cards;
}

async function readMemoryCards(memoryPath: string): Promise<{ cards: IntelligenceCard[]; moreNotes: number }> {
  let moreNotes = 0;
  const cards: IntelligenceCard[] = [];

  try {
    const content = await readCapped(memoryPath);
    const stats = await fs.stat(memoryPath);
    const lastUpdated = stats.mtime.toISOString();

    // Notes without a heading of their own are one card each. A heading alone is a note too.
    const notes = readNotes(content).flatMap(({ section, block, items, text }) => {
      const heading = block ?? section;
      return heading === null ? items.map((item) => ["Notes", item]) : [[heading, text || heading]];
    });
    moreNotes = Math.max(0, notes.length - MAX_CARDS);
    for (const [heading, text] of notes.slice(0, MAX_CARDS)) {
      const card = parseSection(heading, text, "native-memory", lastUpdated);
      if (card) cards.push(card);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { cards: [], moreNotes: 0 };
    }
    throw error;
  }

  return { cards, moreNotes };
}

/**
 * Parse governance.json into intelligence cards
 */
export async function parseGovernanceJson(governancePath: string): Promise<IntelligenceCard[]> {
  const cards: IntelligenceCard[] = [];

  try {
    const content = await readCapped(governancePath);
    const governance = JSON.parse(content);
    const lastUpdated = governance.constitution?.updatedAt || new Date().toISOString();

    // Our old sample text says nothing about this project.
    if (isSampleConstitution(governance.constitution)) governance.constitution = {};

    // Parse constitution directive
    if (governance.constitution?.directive) {
      cards.push({
        id: `gov-constitution-${Date.now()}`,
        title: "Constitution Directive",
        category: "architecture",
        content: governance.constitution.directive,
        priority: "critical",
        estimatedTokens: estimateTokens(governance.constitution.directive),
        source: "governance",
        tags: ["constitution", "directive"],
        lastUpdated,
      });
    }

    // Parse vision (as single card)
    if (governance.constitution?.vision && Array.isArray(governance.constitution.vision)) {
      const visionText = governance.constitution.vision.join(" | ");
      cards.push({
        id: `gov-vision-${Date.now()}`,
        title: "Vision Statement",
        category: "architecture",
        content: visionText,
        priority: "high",
        estimatedTokens: estimateTokens(visionText),
        source: "governance",
        tags: ["vision", "strategy"],
        lastUpdated,
      });
    }

    // Parse blocked workstreams
    if (governance.workstreams && Array.isArray(governance.workstreams)) {
      governance.workstreams
        .filter((ws: { status: string }) => ws.status === "blocked")
        .forEach((ws: { name: string; description: string; id: string }) => {
          cards.push({
            id: `gov-blocked-${ws.id}`,
            title: `BLOCKED: ${ws.name}`,
            category: "decision",
            content: ws.description,
            priority: "critical",
            estimatedTokens: estimateTokens(ws.description),
            source: "governance",
            tags: ["blocked", "workstream"],
            lastUpdated,
          });
        });
    }

    // Parse critical sentinel logs (only last 5)
    if (governance.sentinelLog && Array.isArray(governance.sentinelLog)) {
      governance.sentinelLog
        .filter((log: { severity: string }) => log.severity === "critical")
        .slice(-5)
        .forEach((log: { message: string; id: string; timestamp: number }) => {
          cards.push({
            id: `gov-sentinel-${log.id}`,
            title: "Critical Governance Alert",
            category: "rule",
            content: log.message,
            priority: "critical",
            estimatedTokens: estimateTokens(log.message),
            source: "governance",
            tags: ["sentinel", "critical"],
            lastUpdated: new Date(log.timestamp).toISOString(),
          });
        });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      // File not found - return empty array
      return [];
    }
    throw error;
  }

  return cards;
}

/**
 * Get intelligence cards from all sources
 */
export async function getAllIntelligenceCards(
  projectRoot: string
): Promise<IntelligenceCardBudget> {
  const memoryPath = await claudeMemoryPath(projectRoot);

  // Governance path
  const governancePath = path.join(projectRoot, ".claude", "governance.json");

  // Parse all sources
  const [memory, governanceCards] = await Promise.all([
    memoryPath ? readMemoryCards(memoryPath) : { cards: [], moreNotes: 0 },
    parseGovernanceJson(governancePath),
  ]);

  // Combine and sort by priority
  const allCards = [...memory.cards, ...governanceCards];

  const priorityOrder = { critical: 0, high: 1, medium: 2, low: 3 };
  allCards.sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]);

  // Calculate statistics
  const totalTokens = allCards.reduce((sum, card) => sum + card.estimatedTokens, 0);

  const categoryCounts: Record<string, number> = {};
  const priorityCounts: Record<string, number> = {};

  allCards.forEach((card) => {
    categoryCounts[card.category] = (categoryCounts[card.category] || 0) + 1;
    priorityCounts[card.priority] = (priorityCounts[card.priority] || 0) + 1;
  });

  return {
    cards: allCards,
    totalTokens,
    cardCount: allCards.length,
    moreNotes: memory.moreNotes,
    categoryCounts,
    priorityCounts,
  };
}

/**
 * Get compact intelligence cards for agent context injection (only critical and high priority)
 */
export async function getCompactIntelligenceCards(
  projectRoot: string
): Promise<IntelligenceCardBudget> {
  const fullBudget = await getAllIntelligenceCards(projectRoot);

  // Filter to only critical and high priority
  const compactCards = fullBudget.cards.filter(
    (card) => card.priority === "critical" || card.priority === "high"
  );

  // Recalculate statistics
  const totalTokens = compactCards.reduce((sum, card) => sum + card.estimatedTokens, 0);

  const categoryCounts: Record<string, number> = {};
  const priorityCounts: Record<string, number> = {};

  compactCards.forEach((card) => {
    categoryCounts[card.category] = (categoryCounts[card.category] || 0) + 1;
    priorityCounts[card.priority] = (priorityCounts[card.priority] || 0) + 1;
  });

  return {
    cards: compactCards,
    totalTokens,
    cardCount: compactCards.length,
    moreNotes: fullBudget.moreNotes,
    categoryCounts,
    priorityCounts,
  };
}
